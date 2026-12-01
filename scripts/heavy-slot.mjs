#!/usr/bin/env node
// heavy-slot — the machine-wide queue for heavy gate steps (fix
// heavy-step-queue). Every worktree of the repo shares ONE queue file under the
// git common dir, and at most `slots` (2 by default) heavy steps run at once. A heavy
// step runs contained: its own process group, a systemd user scope with
// MemoryHigh/MemoryMax when `systemd-run --user` works, and oom_score_adj 1000
// so a global OOM picks it before the editor.
//
//   node .claude/hooks/heavy-slot.mjs status             # print the queue; exit 0
//   node .claude/hooks/heavy-slot.mjs run -- <cmd> [args] # queued, contained; exits with the command's code (75 when preempted)
//   node .claude/hooks/heavy-slot.mjs wait-mem --step <passo> # after a memory kill: tidy the tree, wait for memory; 0 go, 2 refused, 3 ceiling, 4 already resumed
//   node .claude/hooks/heavy-slot.mjs config             # the effective limits, their origin and what was ignored
//   node .claude/hooks/heavy-slot.mjs config-question <key> <value> # the question the user answers to change one
//
// Library: withHeavySlot(kind, fn, opts), heavyQueueStatus(opts),
// heavyStepRunning(root), heavyWorktreeRoot(dir), parsePidStart(statText),
// heavyConfig(opts), configQuestion(key, value, opts), parseConfigQuestion(text),
// writeConfigKey(key, value, opts), configPath(opts), stopWorktreeSteps(root),
// heavyLaneOf(root), heavyAdmissionOrder(entries), heavyNextAdmissible(entries,
// claims), heavyPreemptVictim(entries, requesterId, opts), heavyLastPreemptAt(root),
// heavyPreemptTicket(root, kind, sinceMs), heavySafeName(text), withLockSync(lock,
// fn), HEAVY_PREEMPTED_EXIT, HEAVY_MEM_KILLED_EXIT, HEAVY_E2E_TIMEOUT_MS,
// HEAVY_TICKET_TTL_MS. withHeavySlot's opts.onTeardown(reason) is an async
// cleanup of the caller, run after the current command is ended and before the
// entry leaves the queue on a preemption (75), a memory kill (76) or a
// SIGINT/SIGTERM that found the entry running; reason: preempted|memory|signal.
//
// Limits: <dir>/config.json, one per machine (pipeline-exemplos-autonomia
// AC-51): slots, memHigh, memMax, mutateConcurrency, waitCeilingHours,
// warnMinutes, mutateSample (AC-56) and preemptGraceMinutes. The file wins over
// the default; an environment variable can only tighten a limit, and none
// exists for preemptGraceMinutes. Only answer-gate.mjs writes the file, on the
// user's answer.
//
// Queue file: <git-common-dir>/gated-heavy/queue.json (HEAVY_SLOT_DIR
// overrides), edited only under the mutex <dir>/lock/ (atomic mkdir, with
// owner.json = { pid, pidStart }), written to a temp file and renamed.
// tickets.json and e2e-claims.json beside it are edited under the same mutex.
//
// One e2e per worktree (fix e2e-stack-heavy-queue): a run.mjs never starts
// while another one of the same worktree holds its compose project — a
// running `e2e` entry, or a claim (e2e-claims.json) of a run.mjs under a
// parent slot, which takes no entry of its own (withE2eClaim).
//
// Lanes (fix heavy-queue-hotfix-priority-preempt): an entry records the lane of
// its worktree when it enters — `hotfix` while the tree's item is a live
// /hotfix (current.json, never the environment), else `normal`. Waiting
// entries are admitted hotfix first, by seq inside a lane. A hold past warnMs
// is only shown; the one exception to "nobody is killed for holding a slot" is
// the preemption: a waiting `incident` hotfix that found no slot for
// preemptGraceMinutes asks the newest normal running step of another worktree
// to yield. That owner ends its command, puts the tree back
// (restoreAfterPreempt), frees the slot leaving a ticket with its original seq
// (tickets.json, HEAVY_TICKET_TTL_MS) and exits HEAVY_PREEMPTED_EXIT (75); the
// re-run of the same step consumes the ticket and keeps its place.

import { cli as gcli, cliShort as gcliShort } from "./plugin-root.mjs";
import { namesScript } from "./plugin-root.mjs";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { constants as osConstants } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { exitAfterFlush } from "./exit-after-flush.mjs";
import { readState, stateDir } from "./state.mjs";
import { loadPackages } from "./packages.mjs";

const DEFAULTS = {
  pollMs: 2000,
  noticeMs: 30_000,
  killGraceMs: 10_000,
};
// EX_TEMPFAIL: the step was preempted by a hotfix — run the same command again.
export const HEAVY_PREEMPTED_EXIT = 75;

export const HEAVY_MEM_KILLED_EXIT = 76;
// MemTotal / MemAvailable of a /proc/meminfo text, in bytes; null when the line
// is missing or its value is not a number.
export function heavyReadMemInfo(text) {
  const field = (name) => {
    const m = new RegExp(`^${name}:\\s*(\\S+)\\s*kB`, "m").exec(String(text ?? ""));
    if (!m || !/^\d+$/.test(m[1])) return null;
    return Number(m[1]) * 1024;
  };
  return { total: field("MemTotal"), available: field("MemAvailable") };
}
// Bytes as GiB, floored to one decimal.
const gibText = (b) => (Math.floor((b * 10) / 2 ** 30) / 10).toFixed(1);
// min(memMax, half the machine) in bytes; null when the total is unusable.
export function heavyMemLimit({ memTotal, memMax }) {
  if (!Number.isInteger(memTotal) || memTotal <= 0) return null;
  return Math.min(memMax, Math.floor(memTotal / 2));
}
// Blocks until available memory reaches `limit`: 0 = enough, 2 = meminfo
// unreadable from the start, 3 = ceiling passed (strictly greater) without it.
export async function heavyWaitForMemory({ read, now, sleep, limit, ceilingMs, ceilingHours, pollMs, write }) {
  const gib = gibText;
  const start = now();
  let shown = null;
  let noticedUnreadable = false;
  let first = true;
  for (;;) {
    const { available } = read();
    if (available === null || available === undefined) {
      if (first) {
        write("heavy: cannot read meminfo\n");
        return 2;
      }
      if (!noticedUnreadable) {
        noticedUnreadable = true;
        write("heavy: cannot read meminfo — still waiting\n");
      }
    } else {
      if (available >= limit) return 0;
      const text = `heavy: waiting for memory (${gib(available)}G free, need ${gib(limit)}G)`;
      if (text !== shown) {
        shown = text;
        write(`${text}\n`);
      }
    }
    first = false;
    if (now() - start > ceilingMs) {
      write(`heavy: memory did not come back in ${ceilingHours}h — end the run with wf.mjs bail\n`);
      return 3;
    }
    await sleep(pollMs);
  }
}
// ---- the single resume of a step killed for memory (`wait-mem`)

const MEM_STEPS = new Set(["mechanic", "premutate", "target", "run", "e2e"]);
const memResumesFile = (root) => join(stateDir(root), "mem-resumes.json");
const memResumesLock = (root) => join(stateDir(root), "mem-resumes.lock");

// The key of a resume: the item, the step, and where the item stands.
function memResumeKey(root, step) {
  const st = readState(root);
  const round = Number.isInteger(st?.gate?.round) ? st.gate.round : null;
  return { item: st?.item ?? null, step, stage: st?.stage ?? null, round };
}

// The records of the file; absent, empty, corrupt or of the wrong shape = none.
function readMemResumes(root) {
  try {
    const parsed = JSON.parse(readFileSync(memResumesFile(root), "utf8"));
    return Array.isArray(parsed?.records) ? parsed.records.filter((r) => r && typeof r === "object") : [];
  } catch {
    return [];
  }
}

const sameKey = (a, b) => a.item === b.item && a.step === b.step && a.stage === b.stage && a.round === b.round;

// Whether the step was already resumed once in this state of the item (read only).
function heavyMemResumed(root, step) {
  const key = memResumeKey(root, step);
  return readMemResumes(root).some((r) => sameKey(r, key));
}

// Registers the resume under a mutex, checking again inside it: of any number
// of concurrent callers with one key at most one gets `registered: true`.
export function heavyMemResume(root, { step }) {
  const key = memResumeKey(root, step);
  return withLockSync(memResumesLock(root), () => {
    const records = readMemResumes(root);
    if (records.some((r) => sameKey(r, key))) return { registered: false, key };
    const file = memResumesFile(root);
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify({ records: [...records, key] }, null, 2) + "\n");
      renameSync(tmp, file);
    } finally {
      rmSync(tmp, { force: true });
    }
    return { registered: true, key };
  });
}
// Memory admission: the entry that has its turn goes in only when what is free
// after the reservation of the entries admitted in the last 60 s (`recent`, each
// counted at `limit`) still holds a step of its own.
export function heavyMemAdmit({ available, limit, recent }) {
  const free = available - limit * recent;
  return { admit: free >= limit, free };
}
// An admission this young still has its memory to grow into: it is reserved.
const MEM_RESERVE_MS = 60_000;
// The meminfo text the admission reads: HEAVY_MEMINFO, else /proc/meminfo; null when unreadable.
function readMemInfoText() {
  try {
    return readFileSync(process.env.HEAVY_MEMINFO || "/proc/meminfo", "utf8");
  } catch {
    return null;
  }
}
let memSkipWarned = false; // the "memory check skipped" line: once per process
// A command the kernel killed for memory (fix heavy-step-oom-auto-resume AC-9):
// not ended by the queue itself, and SIGKILL, 137, or — with the scope's
// oom_kill count up — a non-zero exit or the SIGTERM systemd sends the rest of
// a scope it stops for an OOM kill (OOMPolicy=stop). An unreadable count is 0;
// exit 0 always wins.
export function heavyMemKilled({ status, signal, oomBefore, oomAfter, byQueue }) {
  if (byQueue || status === 0) return false;
  if (signal === "SIGKILL" || status === 137) return true;
  const before = Number.isFinite(oomBefore) ? oomBefore : 0;
  const after = Number.isFinite(oomAfter) ? oomAfter : 0;
  if (!(after > before)) return false;
  return (status !== null && status !== undefined) || signal === "SIGTERM";
}
// How long a preempted step keeps its place (its original seq) in the queue.
export const HEAVY_TICKET_TTL_MS = 30 * 60_000;
// What a slot.run refused after a preemption request rejects with.
const PREEMPTED = "heavy: preempted";
// A lock/ without owner.json younger than this is still being created.
const LOCK_FORMING_MS = 10_000;

// The filesystem's idea of "now": the mtime of a probe file written in `dir`.
function fsNow(dir) {
  const probe = join(dir, `.now.${process.pid}.${randomBytes(4).toString("hex")}`);
  writeFileSync(probe, "");
  try {
    return statSync(probe).mtimeMs;
  } finally {
    rmSync(probe, { force: true });
  }
}
const LOCK_RETRY_MS = 15;
const KINDS = new Set(["mechanic", "mutate", "run", "e2e"]);
const USAGE =
  `usage: ${gcli("heavy-slot")} status | config | config-question <key> <value> | wait-mem --step <mechanic|premutate|target|run|e2e> | run -- <cmd> [args…]`;
const NO_SYSTEMD = "heavy: systemd-run --user unavailable — running without memory containment";

// ------------------------------------------------------------------- /proc

// Field 22 (starttime) of a /proc/<pid>/stat line. `comm` (field 2) may hold
// spaces and parentheses, so fields are counted after the LAST ')'.
export function parsePidStart(statText) {
  return Number(statFields(statText)[19]);
}

// Fields 3.. of a stat line: [0] state, [1] ppid, [2] pgrp, [19] starttime.
function statFields(text) {
  return String(text)
    .slice(String(text).lastIndexOf(")") + 2)
    .trim()
    .split(/\s+/);
}

function readStat(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    const f = statFields(readFileSync(`/proc/${pid}/stat`, "utf8"));
    return { state: f[0], ppid: Number(f[1]), pgrp: Number(f[2]), start: Number(f[19]) };
  } catch {
    return null;
  }
}

export const pidStartOf = (pid) => readStat(pid)?.start ?? null;

// Alive = present, not a zombie, and the same process (same start time).
export function pidAlive(pid, start) {
  const s = readStat(pid);
  return !!s && s.state !== "Z" && s.start === start;
}

function procPids() {
  try {
    return readdirSync("/proc")
      .filter((d) => /^\d+$/.test(d))
      .map(Number);
  } catch {
    return [];
  }
}

// A process group lives while a non-zombie process is in it. A leader that
// exists with another start time means the number was reused: that group is
// not ours, it counts as dead and never gets a signal.
function groupAlive(pgid, pgidStart) {
  if (!Number.isInteger(pgid) || pgid <= 0) return false;
  const leader = readStat(pgid);
  if (leader && leader.state !== "Z") return leader.start === pgidStart;
  if (leader && leader.start !== pgidStart) return false;
  // Leader gone (or a zombie of the same start): any live member keeps it.
  let signalable = false;
  try {
    process.kill(-pgid, 0);
    signalable = true;
  } catch (e) {
    signalable = e.code === "EPERM";
  }
  if (!signalable) return false;
  return procPids().some((p) => {
    const s = readStat(p);
    return !!s && s.pgrp === pgid && s.state !== "Z";
  });
}

// ------------------------------------------------------------------ config

const envInt = (name, min) => {
  const v = process.env[name];
  if (v === undefined || v === "" || !/^\d+$/.test(v.trim())) return undefined;
  const n = Number(v);
  return n >= min ? n : undefined;
};

function git(dir, args) {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

// `git rev-parse --show-toplevel` of `dir`: the worktree the caller is in,
// never the main checkout (for a linked worktree they differ).
export function heavyWorktreeRoot(dir) {
  return git(dir ?? process.cwd(), ["rev-parse", "--show-toplevel"]) || null;
}

// ------------------------------------------------------------------- lanes

// The stages of a /hotfix that is still at work (it starts in `tests`).
const LIVE_HOTFIX_STAGES = new Set(["tests", "implementation", "validation"]);
const NORMAL_LANE = Object.freeze({ lane: "normal", hotfixKind: null });

// The lane of the tree whose top is `top`, from its own current.json: a /hotfix
// in `tests`–`validation` with no `bail` is `hotfix`, whose kind is the state's
// `incident` or `small` (anything else: `small` — priority, no preemption).
// Nothing else — and never an environment variable — makes a lane.
function laneOfTree(top) {
  if (!top) return { ...NORMAL_LANE };
  let st = null;
  try {
    st = JSON.parse(readFileSync(join(top, ".claude", "state", "current.json"), "utf8"));
  } catch {
    return { ...NORMAL_LANE };
  }
  if (!st || typeof st !== "object" || Array.isArray(st)) return { ...NORMAL_LANE };
  if (st.type !== "hotfix" || st.bail || !LIVE_HOTFIX_STAGES.has(st.stage)) return { ...NORMAL_LANE };
  return { lane: "hotfix", hotfixKind: st.hotfixKind === "incident" || st.hotfixKind === "small" ? st.hotfixKind : "small" };
}

// heavyLaneOf(root) → { lane, hotfixKind } of the git tree `root` is in. Never throws.
export function heavyLaneOf(root) {
  try {
    return laneOfTree(heavyWorktreeRoot(root));
  } catch {
    return { ...NORMAL_LANE };
  }
}

// R-8: a name shown on one line — every control character (U+0000–U+001F,
// U+007F) becomes `?`, and above 80 code points it is cut to 79 and `…`.
export function heavySafeName(text) {
  const cps = [...String(text ?? "")].map((c) => (/[\u0000-\u001f\u007f]/.test(c) ? "?" : c));
  return cps.length > 80 ? `${cps.slice(0, 79).join("")}…` : cps.join("");
}

function queueDirFor(root, optsDir) {
  const given = optsDir ?? process.env.HEAVY_SLOT_DIR;
  if (given) return resolve(given);
  const common = git(root, ["rev-parse", "--git-common-dir"]);
  if (!common) throw new Error(`heavy: cannot resolve git common dir for ${root}`);
  return join(resolve(root, common), "gated-heavy");
}

// The limits of AC-51: default, range, and the variable that may tighten it.
const MEM = { mem: true, min: 1, max: 64 };
const LIMITS = {
  slots: { def: 2, min: 1, max: 8, env: "HEAVY_SLOTS" },
  memHigh: { def: "10G", ...MEM, env: "GATE_MEM_HIGH" },
  memMax: { def: "13G", ...MEM, env: "GATE_MEM_MAX" },
  mutateConcurrency: { def: 4, min: 1, max: 16, env: "GATE_MUTATE_CONCURRENCY" },
  waitCeilingHours: { def: 12, min: 1, max: 72 },
  warnMinutes: { def: 20, min: 1, max: 240 },
  // AC-56: the mutants gate-mutate aims at per package and run in files with
  // no risk axis (it draws mutateSample / 2 changed lines). 0 turns sampling
  // off — a heavier run — so the variable may lower the value but never to 0.
  // 1 is no sample at all (half of it is zero lines): the range is 0 or 2–20000.
  mutateSample: { def: 1000, min: 0, max: 20000, except: [1], env: "GATE_MUTATE_SAMPLE", envMin: 1 },
  // How long a waiting `incident` hotfix with no free slot waits before it
  // asks for a preemption; 0 turns preemption off. No variable: the
  // environment can neither lower nor raise it (R-7).
  preemptGraceMinutes: { def: 5, min: 0, max: 120 },
};
// The budget a caller gives `node scripts/e2e/run.mjs` (gate-mechanic's e2e
// step, merge-approved's post-merge check): the run waits in this queue first
// (waitCeilingHours, at most 72 h), then runs for up to 15 minutes.
export const HEAVY_E2E_TIMEOUT_MS = LIMITS.waitCeilingHours.max * 3_600_000 + 900_000;
const CONFIG_KEYS = Object.keys(LIMITS);
const CONFIG_FILE = "config.json";

const gigs = (v) => Number(String(v).slice(0, -1));
const amount = (key, v) => (LIMITS[key].mem ? gigs(v) : v);
const rangeOf = (key) => {
  const l = LIMITS[key];
  if (l.mem) return `<n>G, ${l.min}–${l.max}`;
  return l.except ? `an integer ${l.min} or ${l.except.at(-1) + 1}–${l.max}` : `an integer ${l.min}–${l.max}`;
};

// A value as the file holds it: an integer, or "<n>G" for memory. Never coerced.
function validValue(key, v) {
  const l = LIMITS[key];
  if (l.mem) return typeof v === "string" && /^[1-9]\d*G$/.test(v) && gigs(v) >= l.min && gigs(v) <= l.max;
  return Number.isInteger(v) && v >= l.min && v <= l.max && !(l.except ?? []).includes(v);
}

// A value typed on a command line or carried by a variable, as the file holds it.
function parseValue(key, text) {
  if (LIMITS[key].mem || typeof text !== "string") return text;
  return /^\d+$/.test(text) ? Number(text) : text;
}

function configDir(opts = {}) {
  const env = opts.env ?? process.env;
  const given = opts.dir ?? env.HEAVY_SLOT_DIR;
  if (given) return resolve(given);
  const root = resolve(opts.root ?? process.cwd());
  const common = git(root, ["rev-parse", "--git-common-dir"]);
  return common ? join(resolve(root, common), "gated-heavy") : null;
}

export function configPath(opts = {}) {
  const dir = configDir(opts);
  if (!dir) throw new Error("heavy: cannot resolve git common dir for the config file");
  return join(dir, CONFIG_FILE);
}

// The valid keys of the file (absent file = none), plus what was ignored.
function readConfigFile(dir) {
  const values = {};
  let raw = null;
  try {
    raw = dir ? readFileSync(join(dir, CONFIG_FILE), "utf8") : null;
  } catch {
    raw = null;
  }
  if (raw === null) return { values, invalid: [] };
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { values, invalid: [`${CONFIG_FILE} is not a JSON object`] };
  }
  const invalid = [];
  for (const key of CONFIG_KEYS) {
    if (!Object.hasOwn(parsed, key)) continue;
    if (validValue(key, parsed[key])) values[key] = parsed[key];
    else invalid.push(`${key}: ${JSON.stringify(parsed[key])} in ${CONFIG_FILE} is not ${rangeOf(key)}`);
  }
  const high = values.memHigh ?? LIMITS.memHigh.def;
  const max = values.memMax ?? LIMITS.memMax.def;
  if (gigs(max) < gigs(high)) {
    delete values.memHigh;
    delete values.memMax;
    invalid.push(`memHigh ${high} above memMax ${max} in ${CONFIG_FILE}`);
  }
  return { values, invalid };
}

// The effective limits. Never throws: an unreadable or invalid source falls
// back to the default and is named in `invalid`, so a bad value cannot take
// the queue down.
export function heavyConfig(opts = {}) {
  const env = opts.env ?? process.env;
  const file = readConfigFile(configDir(opts));
  const out = {};
  const origins = {};
  const invalid = [...file.invalid];
  for (const key of CONFIG_KEYS) {
    const inFile = Object.hasOwn(file.values, key);
    out[key] = inFile ? file.values[key] : LIMITS[key].def;
    origins[key] = inFile ? "file" : "default";
  }
  for (const key of CONFIG_KEYS) {
    const name = LIMITS[key].env;
    const raw = name ? env[name] : undefined;
    if (raw === undefined || raw === "") continue;
    const v = parseValue(key, raw);
    if (!validValue(key, v)) invalid.push(`${name}=${raw} is not ${rangeOf(key)}`);
    else if (v < (LIMITS[key].envMin ?? -Infinity)) invalid.push(`${name}=${raw} would turn ${key} off — only the config file can`);
    else if (amount(key, v) > amount(key, out[key])) invalid.push(`${name}=${raw} would raise ${key} above ${out[key]}`);
    else if (amount(key, v) < amount(key, out[key])) {
      out[key] = v;
      origins[key] = "env";
    }
  }
  // A maximum tightened under the high mark takes the high mark down with it.
  if (gigs(out.memHigh) > gigs(out.memMax)) {
    out.memHigh = out.memMax;
    origins.memHigh = "env";
  }
  return { ...out, origins, invalid };
}

// `value` as the file will hold it, checked against the range and against the
// other half of the memory pair as the FILE has it (the environment's
// tightening is not what gets written).
function checkedValue(key, value, opts) {
  if (!Object.hasOwn(LIMITS, String(key))) {
    throw new Error(`heavy: unknown config key ${key} — one of ${CONFIG_KEYS.join(", ")}`);
  }
  const v = parseValue(key, value);
  if (!validValue(key, v)) throw new Error(`heavy: ${key} = ${value} is refused — ${rangeOf(key)}`);
  const file = readConfigFile(configDir(opts)).values;
  const high = key === "memHigh" ? v : (file.memHigh ?? LIMITS.memHigh.def);
  const max = key === "memMax" ? v : (file.memMax ?? LIMITS.memMax.def);
  if (gigs(max) < gigs(high)) throw new Error(`heavy: ${key} = ${value} is refused — memMax ${max} below memHigh ${high}`);
  return v;
}

// The question the user answers to change one limit. Throws on an unknown key
// or a value the file could not hold; never writes.
export function configQuestion(key, value, opts = {}) {
  const v = checkedValue(key, value, opts);
  return {
    question: `Definir ${key} = ${v} na fila pesada desta máquina? (atual: ${heavyConfig(opts)[key]})`,
    approve: "Definir",
    reject: "Manter",
  };
}

export function parseConfigQuestion(text) {
  const m = /^Definir (\S+) = (\S+) na fila pesada desta máquina\? \(atual: (\S+)\)$/.exec(String(text ?? ""));
  return m ? { key: m[1], value: m[2], current: m[3] } : null;
}

// Changes one key, keeping the other valid keys; a broken file is replaced by
// one holding only this key. Temp file + rename, so a reader never sees half.
export function writeConfigKey(key, value, opts = {}) {
  const v = checkedValue(key, value, opts);
  const file = configPath(opts);
  const dir = dirname(file);
  const next = { ...readConfigFile(dir).values, [key]: v };
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.${CONFIG_FILE}.${process.pid}.${randomBytes(4).toString("hex")}`);
  try {
    writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n");
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
  return file;
}

function config(opts = {}) {
  const root = resolve(opts.root ?? process.cwd());
  const dir = queueDirFor(root, opts.dir);
  const limits = heavyConfig({ dir });
  return {
    root,
    dir,
    slots: opts.slots ?? limits.slots,
    memHigh: limits.memHigh,
    memMax: limits.memMax,
    pollMs: opts.pollMs ?? envInt("HEAVY_SLOT_POLL_MS", 1) ?? DEFAULTS.pollMs,
    noticeMs: opts.noticeMs ?? envInt("HEAVY_SLOT_NOTICE_MS", 1) ?? DEFAULTS.noticeMs,
    warnMs: opts.warnMs ?? limits.warnMinutes * 60_000,
    killGraceMs: opts.killGraceMs ?? envInt("HEAVY_SLOT_KILL_GRACE_MS", 0) ?? DEFAULTS.killGraceMs,
  };
}

// The slot limit at this admission check: the caller's own, else the config
// file as it is now (the environment can still only tighten it).
const slotLimit = (cfg, opts) => opts.slots ?? heavyConfig({ dir: cfg.dir }).slots;

const systemdRunBin = () => process.env.HEAVY_SYSTEMD_RUN || "systemd-run";
const systemctlBin = () => process.env.HEAVY_SYSTEMCTL || "systemctl";
const cgroupFs = () => process.env.HEAVY_CGROUP_FS || "/sys/fs/cgroup";
const oomScoreAdj = () => {
  const v = Number(process.env.HEAVY_OOM_SCORE_ADJ ?? 1000);
  return Number.isInteger(v) && v >= -1000 && v <= 1000 ? v : 1000;
};

// ------------------------------------------------------------------ scopes

function scopeCgroup(scope) {
  const r = spawnSync(systemctlBin(), ["--user", "show", "-p", "ControlGroup", "--value", scope], {
    encoding: "utf8",
    timeout: 10_000,
  });
  return r.status === 0 ? (r.stdout || "").trim() : "";
}

// The `oom_kill` count of a scope's memory.events; unreadable is 0.
function oomKillOf(cg) {
  if (!cg) return 0;
  try {
    const m = /^oom_kill\s+(\d+)/m.exec(readFileSync(join(cgroupFs(), cg, "memory.events"), "utf8"));
    return m ? Number(m[1]) : 0;
  } catch {
    return 0;
  }
}

// How long the end of a scope is waited for once its command returned, when
// that end can still change the verdict (AC-9).
const SCOPE_SETTLE_MS = 1000;
const SCOPE_RUNNING = new Set(["active", "activating", "deactivating", "reloading", "refreshing"]);

// A unit's ActiveState and Result as systemd keeps them; "" when unreadable.
function scopeState(scope) {
  const r = spawnSync(systemctlBin(), ["--user", "show", "-p", "ActiveState", "-p", "Result", scope], {
    encoding: "utf8",
    timeout: 10_000,
  });
  const props = {};
  for (const line of r.status === 0 ? (r.stdout || "").split("\n") : []) {
    const m = /^(\w+)=(.*)$/.exec(line.trim());
    if (m) props[m[1]] = m[2];
  }
  return { active: props.ActiveState ?? "", result: props.Result ?? "" };
}

// The end of a command's scope (AC-9). With OOMPolicy=stop — systemd's
// default — an OOM kill makes systemd stop the whole scope and remove its
// cgroup within milliseconds, so a sampled oom_kill misses it; the unit's
// Result (`oom-kill`, kept on the failed unit) is the record. Waits up to `ms`
// for the unit to stop; a failed unit is reset so failed scopes never pile up.
async function scopeEnd(scope, ms) {
  const until = Date.now() + ms;
  let s = scopeState(scope);
  while (SCOPE_RUNNING.has(s.active) && Date.now() < until) {
    await sleep(25);
    s = scopeState(scope);
  }
  if (s.active === "failed") spawnSync(systemctlBin(), ["--user", "reset-failed", scope], { stdio: "ignore", timeout: 10_000 });
  return s;
}

// A scope lives while its cgroup holds a process. The pgid is never consulted:
// a process that left the group (setsid) is still in the scope.
function scopeAlive(scope) {
  const cg = scopeCgroup(scope);
  if (!cg) return false;
  try {
    return readFileSync(join(cgroupFs(), cg, "cgroup.procs"), "utf8")
      .split("\n")
      .some((l) => l.trim());
  } catch {
    return false;
  }
}

function commandAlive(e) {
  if (e.scope) return scopeAlive(e.scope);
  return e.pgid != null && groupAlive(e.pgid, e.pgidStart);
}

function entryAlive(e) {
  if (!e || typeof e !== "object") return false;
  if (e.state === "waiting") return pidAlive(e.pid, e.pidStart);
  return pidAlive(e.pid, e.pidStart) || commandAlive(e);
}

let probed = null; // { bin, ok } — the systemd-run probe, once per process and binary
let warned = false;

function systemdAvailable() {
  const bin = systemdRunBin();
  if (probed?.bin !== bin) {
    const r = spawnSync(bin, ["--user", "--scope", "--quiet", "true"], { stdio: "ignore", timeout: 15_000 });
    probed = { bin, ok: r.status === 0 };
  }
  if (!probed.ok && !warned) {
    warned = true;
    process.stderr.write(`${NO_SYSTEMD}\n`);
  }
  return probed.ok;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Kill what is left of a command: SIGTERM, then SIGKILL after the grace. By
// the scope when there is one, else by the group — and only while the group
// is provably still the one we started (pgidStart).
async function terminate(cmd, graceMs) {
  if (!cmd) return;
  const alive = () => (cmd.scope ? scopeAlive(cmd.scope) : groupAlive(cmd.pgid, cmd.pgidStart));
  const send = (sig) => {
    if (cmd.scope) {
      spawnSync(systemctlBin(), ["--user", "kill", `--signal=${sig}`, cmd.scope], { stdio: "ignore", timeout: 10_000 });
    } else if (groupAlive(cmd.pgid, cmd.pgidStart)) {
      try {
        process.kill(-cmd.pgid, sig);
      } catch {
        /* already gone */
      }
    }
  };
  if (!alive()) return;
  send("SIGTERM");
  const end = Date.now() + graceMs;
  while (Date.now() < end) {
    await sleep(Math.min(50, Math.max(1, end - Date.now())));
    if (!alive()) return;
  }
  if (!alive()) return;
  send("SIGKILL");
  const stop = Date.now() + 2000;
  while (Date.now() < stop && alive()) await sleep(50);
}

// ------------------------------------------------------------ queue + mutex

const queueFile = (dir) => join(dir, "queue.json");
const lockDir = (dir) => join(dir, "lock");

function readQueue(dir) {
  try {
    const q = JSON.parse(readFileSync(queueFile(dir), "utf8"));
    return { v: 1, seq: Number(q.seq) || 0, entries: Array.isArray(q.entries) ? q.entries : [] };
  } catch {
    return { v: 1, seq: 0, entries: [] };
  }
}

function writeQueue(dir, q) {
  const tmp = join(dir, `.queue.json.${process.pid}.${randomBytes(4).toString("hex")}`);
  writeFileSync(tmp, JSON.stringify(q, null, 2) + "\n");
  renameSync(tmp, queueFile(dir));
}

// ----------------------------------------------------------------- tickets

// tickets.json: { tickets: [{ worktree, kind, seq, preemptedAt, expiresAt, by }] }
// — the place a preempted step keeps until its re-run enters (AC-10/AC-11).
// A file of its own: a worktree not rebased yet rewrites queue.json with only
// { v, seq, entries }, and would drop anything else kept there.
const ticketsFile = (dir) => join(dir, "tickets.json");

// The raw text (null when absent) and the list it holds; an unreadable file or
// one of the wrong shape holds no ticket (AC-12).
function readTicketsFile(dir) {
  return readListFile(ticketsFile(dir), "tickets");
}

// The raw text of a `{ <key>: [...] }` file (null when absent) and the list
// it holds; an unreadable file or one of the wrong shape holds none.
function readListFile(file, key) {
  let raw;
  try {
    raw = readFileSync(file, "utf8");
  } catch {
    return { raw: null, list: [] };
  }
  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  const ok = parsed && typeof parsed === "object" && !Array.isArray(parsed) && Array.isArray(parsed[key]);
  return { raw, list: ok ? parsed[key] : [] };
}

const isoTime = (s) => (typeof s === "string" ? Date.parse(s) : NaN);

// A ticket with all six fields of the right type, its TTL exact, unexpired.
function ticketValid(t, now) {
  if (!t || typeof t !== "object" || Array.isArray(t)) return false;
  if (typeof t.worktree !== "string" || !t.worktree || !KINDS.has(t.kind)) return false;
  if (!Number.isInteger(t.seq) || typeof t.by !== "string") return false;
  const from = isoTime(t.preemptedAt);
  const to = isoTime(t.expiresAt);
  return Number.isFinite(from) && Number.isFinite(to) && to - from === HEAVY_TICKET_TTL_MS && to > now;
}

// The valid tickets, one per (worktree, kind): of two, the lowest seq stays,
// with the latest expiry (and the preemption that gave it).
function cleanTickets(list, now) {
  const byKey = new Map();
  for (const t of list) {
    if (!ticketValid(t, now)) continue;
    const key = JSON.stringify([t.worktree, t.kind]);
    const had = byKey.get(key);
    if (!had) {
      byKey.set(key, t);
      continue;
    }
    const newest = isoTime(t.expiresAt) > isoTime(had.expiresAt) ? t : had;
    const seq = Math.min(t.seq, had.seq);
    byKey.set(key, newest.seq === seq ? newest : { ...newest, seq });
  }
  return [...byKey.values()];
}

const ticketsText = (list) => JSON.stringify({ tickets: list }, null, 2) + "\n";

function writeTickets(dir, text) {
  writeAtomic(dir, "tickets.json", text);
}

// Written to a temp file of the same directory and renamed over `name`.
function writeAtomic(dir, name, text) {
  const tmp = join(dir, `.${name}.${process.pid}.${randomBytes(4).toString("hex")}`);
  writeFileSync(tmp, text);
  renameSync(tmp, join(dir, name));
}

// ------------------------------------------------------------------ claims

// e2e-claims.json: { claims: [{ id, worktree, pid, pidStart, at }] } — the
// run.mjs runs that hold their worktree's compose project with no entry of
// their own: under a parent slot (AC-5) they never ask the queue for one. A
// file of its own for the reason tickets.json is one. A claim lives while its
// process does (pid + start time): the claim of a run killed with -9 is
// dropped by the next edit, so it never blocks the worktree for good.
const CLAIMS_FILE = "e2e-claims.json";

const claimValid = (c) =>
  !!c && typeof c === "object" && !Array.isArray(c) && typeof c.worktree === "string" && c.worktree !== "" && Number.isInteger(c.pid) && c.pid > 0;
const liveClaims = (list) => list.filter((c) => claimValid(c) && pidAlive(c.pid, c.pidStart));
const claimsText = (list) => JSON.stringify({ claims: list }, null, 2) + "\n";

// The worktrees whose compose project an e2e holds now: a running `e2e`
// entry's, or a claim's.
function e2eBusy(entries, claims = []) {
  const busy = new Set(entries.filter((e) => e && e.state === "running" && e.kind === "e2e").map((e) => e.worktree));
  for (const c of Array.isArray(claims) ? claims : []) if (claimValid(c)) busy.add(c.worktree);
  return busy;
}

// An `e2e` entry whose worktree is busy waits: its pre-`up` cleanup would tear
// the live stack down.
const e2eBlocked = (e, busy) => e?.kind === "e2e" && busy.has(e.worktree);

// A request (`preemptBy`) stands only while its requester is in the queue and
// still waiting: any other is dropped by every edit, in the same edit that
// reads it (AC-9.g/h).
function dropInvalidRequests(entries) {
  const waiting = new Set(entries.filter((e) => e.state === "waiting").map((e) => e.id));
  for (const e of entries) if (e.preemptBy !== undefined && !waiting.has(e.preemptBy?.id)) delete e.preemptBy;
}

// One attempt at the mutex. Removes a stale one (dead owner, reused pid, or
// no owner.json for LOCK_FORMING_MS) and reports false while it is held.
function tryLock(dir) {
  return tryLockAt(lockDir(dir));
}

// The same, for the mutex directory `lock` itself.
function tryLockAt(lock) {
  try {
    mkdirSync(lock);
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
    return judgeLock(lock);
  }
  try {
    writeFileSync(join(lock, "owner.json"), JSON.stringify({ pid: process.pid, pidStart: pidStartOf(process.pid) }));
    return true;
  } catch (e) {
    // A taker that judged an older mutex stale moved ours aside between the
    // mkdir and this write: we never held it, so try again.
    if (e.code === "ENOENT") return false;
    throw e;
  }
}

// Somebody else holds lock/: remove it when stale, report false either way.
function judgeLock(lock) {
  let ino;
  try {
    ino = statSync(lock).ino;
  } catch {
    return false; // released meanwhile: try again
  }
  let owner = null;
  try {
    owner = JSON.parse(readFileSync(join(lock, "owner.json"), "utf8"));
  } catch {
    owner = null;
  }
  let stale;
  if (owner && Number.isInteger(owner.pid)) stale = !pidAlive(owner.pid, owner.pidStart);
  else {
    // Both ends of the age come from the filesystem clock: this process's own
    // Date may be skewed, and would call a lock still forming stale.
    let age;
    try {
      age = fsNow(dirname(lock)) - statSync(lock).mtimeMs;
    } catch {
      return false; // released meanwhile: try again
    }
    stale = age >= LOCK_FORMING_MS;
  }
  if (stale) {
    // Move it aside first: the rename is atomic, so two takers never both
    // delete a mutex a third one has just made.
    const tomb = `${lock}.stale.${process.pid}.${randomBytes(4).toString("hex")}`;
    try {
      renameSync(lock, tomb);
    } catch {
      return false; // someone else cleared it
    }
    // The mutex judged stale may have been released and re-made by a live
    // taker before the rename: a different inode means we moved theirs, so
    // put it back instead of deleting it.
    let moved;
    try {
      moved = statSync(tomb).ino;
    } catch {
      moved = ino;
    }
    if (moved !== ino) {
      try {
        renameSync(tomb, lock);
        return false;
      } catch {
        /* a third taker made lock/ meanwhile: theirs wins, drop this one */
      }
    }
    rmSync(tomb, { recursive: true, force: true });
  }
  return false;
}

// Removes lock/ only while it is still ours: after a stale-taker race it may
// already belong to someone else.
function unlock(dir) {
  unlockAt(lockDir(dir));
}

function unlockAt(lock) {
  try {
    const owner = JSON.parse(readFileSync(join(lock, "owner.json"), "utf8"));
    if (owner.pid !== process.pid) return;
  } catch {
    return;
  }
  rmSync(lock, { recursive: true, force: true });
}

// The queue's mutex around another short read-modify-write of a file several
// processes edit (test-dedupe.mjs's evidence and spent tally): `lock` is the
// mutex directory itself, taken, judged stale and released as the queue's
// lock/ is. Waits while another live process holds it.
export function withLockSync(lock, fn) {
  mkdirSync(dirname(lock), { recursive: true });
  while (!tryLockAt(lock)) sleepSync(LOCK_RETRY_MS);
  try {
    return fn();
  } finally {
    unlockAt(lock);
  }
}

function editSync(dir, fn) {
  mkdirSync(dir, { recursive: true });
  while (!tryLock(dir)) sleepSync(LOCK_RETRY_MS);
  try {
    return applyEdit(dir, fn);
  } finally {
    unlock(dir);
  }
}

async function edit(dir, fn) {
  mkdirSync(dir, { recursive: true });
  while (!tryLock(dir)) await sleep(LOCK_RETRY_MS);
  try {
    return applyEdit(dir, fn);
  } finally {
    unlock(dir);
  }
}

// Read, drop the dead and the requests that no longer stand, let `fn` change
// the queue, the tickets and the e2e claims (`fn(q, tk, cl)`, `tk.tickets` and
// `cl.claims` already clean), write back what changed. Tickets.json is
// rewritten whenever its text is not the clean list (expired, malformed,
// duplicated, unreadable — AC-12, R-6); e2e-claims.json the same way (a claim
// of a dead process, a malformed one), and never made for an empty list.
function applyEdit(dir, fn) {
  const q = readQueue(dir);
  const before = JSON.stringify(q);
  q.entries = q.entries.filter(entryAlive);
  dropInvalidRequests(q.entries);
  const now = Date.now();
  const file = readTicketsFile(dir);
  const tk = { tickets: cleanTickets(file.list, now) };
  const claimsFile = readListFile(join(dir, CLAIMS_FILE), "claims");
  const cl = { claims: liveClaims(claimsFile.list) };
  const out = fn(q, tk, cl);
  if (JSON.stringify(q) !== before || !existsSync(queueFile(dir))) writeQueue(dir, q);
  const text = ticketsText(cleanTickets(Array.isArray(tk.tickets) ? tk.tickets : [], now));
  if (file.raw === null ? text !== ticketsText([]) : file.raw !== text) writeTickets(dir, text);
  const claims = claimsText(liveClaims(Array.isArray(cl.claims) ? cl.claims : []));
  if (claimsFile.raw === null ? claims !== claimsText([]) : claimsFile.raw !== claims) writeAtomic(dir, CLAIMS_FILE, claims);
  return out;
}

// AC-3: the waiting entries in admission order — every hotfix lane before every
// other (`incident` and `small` alike; no lane = an old entry = normal), seq
// inside a lane. Running entries are left out.
const laneRank = (e) => (e.lane === "hotfix" ? 0 : 1);
const seqOf = (e) => (Number.isFinite(Number(e.seq)) ? Number(e.seq) : Infinity);
export function heavyAdmissionOrder(entries) {
  return (Array.isArray(entries) ? entries : [])
    .filter((e) => e && typeof e === "object" && e.state !== "running")
    .sort((a, b) => laneRank(a) - laneRank(b) || seqOf(a) - seqOf(b) || String(a.id).localeCompare(String(b.id)))
    .map((e) => e.id);
}

// The entry that has its turn: the first of the admission order that may go in.
// An `e2e` entry waits while an `e2e` entry of the SAME worktree runs, or a
// claim of that worktree stands (`claims`: a run.mjs under a parent slot) —
// its pre-`up` cleanup would tear the live stack down; it is skipped, not
// stalled on, so the entries behind it still get their turn.
export function heavyNextAdmissible(entries, claims = []) {
  const list = Array.isArray(entries) ? entries : [];
  const busy = e2eBusy(list, claims);
  const byId = new Map(list.map((e) => [e?.id, e]));
  return heavyAdmissionOrder(list).find((id) => !e2eBlocked(byId.get(id), busy));
}

// Queue order: running by startedAt, then waiting in admission order.
function ordered(entries) {
  const t = (s) => Date.parse(s) || 0;
  const running = entries.filter((e) => e.state === "running").sort((a, b) => t(a.startedAt) - t(b.startedAt));
  const rank = new Map(heavyAdmissionOrder(entries).map((id, i) => [id, i]));
  const waiting = entries.filter((e) => e.state !== "running").sort((a, b) => rank.get(a.id) - rank.get(b.id));
  return [...running, ...waiting];
}

// ------------------------------------------------------------- preemption

const msOf = (s) => {
  const v = isoTime(s);
  return Number.isNaN(v) ? -Infinity : v;
};

// AC-7: the running entry an `incident` hotfix that waited past the grace may
// ask to yield, or null. Only a requester waiting in the hotfix lane with kind
// `incident`, past `graceMs` since it entered and since its last request, with
// every slot taken and no request of its own still pending on a running entry
// of a live owner. The victim: the newest running entry (startedAt, then seq)
// of the normal lane, never asked before, never resumed from a ticket, of a
// live owner and of another worktree — of any kind. A requester the freed
// slot would not admit — an `e2e` one whose worktree an e2e holds (a running
// entry, or one of `claims`, see heavyNextAdmissible) — asks nobody: the
// victim, always of another worktree, could not unblock it.
export function heavyPreemptVictim(entries, requesterId, { now, graceMs, slots, alive, memoryWait = false, claims = [] } = {}) {
  const list = Array.isArray(entries) ? entries.filter((e) => e && typeof e === "object") : [];
  const isAlive = typeof alive === "function" ? alive : (e) => pidAlive(e.pid, e.pidStart);
  const me = list.find((e) => e.id === requesterId);
  if (!me || me.state !== "waiting" || me.lane !== "hotfix" || me.hotfixKind !== "incident") return null;
  if (e2eBlocked(me, e2eBusy(list, claims))) return null;
  if (!(graceMs > 0)) return null;
  const since = Math.max(isoTime(me.enqueuedAt), msOf(me.preemptRequestedAt));
  if (!(now - since >= graceMs)) return null;
  const running = list.filter((e) => e.state === "running");
  // A free slot held back only by memory counts as "no slot" (fix heavy-step-oom-auto-resume AC-8).
  if (!memoryWait && !(running.length >= slots)) return null;
  if (running.some((e) => e.preemptBy?.id === me.id && isAlive(e))) return null;
  const candidates = running.filter(
    (e) => e.lane === "normal" && !e.preemptBy && !e.preemptedAt && e.worktree !== me.worktree && isAlive(e)
  );
  let victim = null;
  for (const e of candidates) {
    const newer = !victim || msOf(e.startedAt) > msOf(victim.startedAt) || (msOf(e.startedAt) === msOf(victim.startedAt) && seqOf(e) > seqOf(victim));
    if (newer) victim = e;
  }
  return victim ? victim.id : null;
}

// The name of a requester as shown on one line: its branch, else its worktree
// folder, else its id — always through heavySafeName.
function requesterName(by, requester) {
  const branch = (typeof by?.branch === "string" && by.branch) || (typeof requester?.branch === "string" && requester.branch) || null;
  const folder = typeof requester?.worktree === "string" ? basename(requester.worktree) : null;
  return heavySafeName(branch ?? folder ?? String(by?.id ?? "?"));
}

// The tickets of a queue directory as the next edit would keep them (read only).
function liveTickets(dir) {
  return cleanTickets(readTicketsFile(dir).list, Date.now());
}

// AC-18: the latest `preemptedAt` of the worktree at `root` — of its valid
// tickets and of its live entries that resumed one — as ISO, or null.
export function heavyLastPreemptAt(root) {
  try {
    const base = resolve(root ?? process.cwd());
    const dir = queueDirFor(base);
    const worktree = heavyWorktreeRoot(base) ?? base;
    const times = [
      ...liveTickets(dir)
        .filter((t) => t.worktree === worktree)
        .map((t) => isoTime(t.preemptedAt)),
      ...readQueue(dir)
        .entries.filter((e) => e && e.worktree === worktree && e.preemptedAt && entryAlive(e))
        .map((e) => isoTime(e.preemptedAt)),
    ].filter(Number.isFinite);
    return times.length ? new Date(Math.max(...times)).toISOString() : null;
  } catch {
    return null;
  }
}

// AC-16: the valid ticket of this worktree and `kind` whose preemption came at
// or after `sinceMs`, or null — the proof that a 75 was a real preemption.
export function heavyPreemptTicket(root, kind, sinceMs) {
  try {
    const base = resolve(root ?? process.cwd());
    const dir = queueDirFor(base);
    const worktree = heavyWorktreeRoot(base) ?? base;
    return liveTickets(dir).find((t) => t.worktree === worktree && t.kind === kind && isoTime(t.preemptedAt) >= sinceMs) ?? null;
  } catch {
    return null;
  }
}

function elapsedOf(e, now = Date.now()) {
  const from = Date.parse(e.state === "running" ? e.startedAt : e.enqueuedAt);
  return Number.isNaN(from) ? 0 : Math.max(0, now - from);
}

function fmtElapsed(ms) {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
}

function heldLabel(warnMs) {
  return warnMs % 60_000 === 0 ? `>${warnMs / 60_000}m` : `>${Math.round(warnMs / 1000)}s`;
}

const heldTooLong = (e, warnMs, now = Date.now()) => e.state === "running" && elapsedOf(e, now) > warnMs;

// ------------------------------------------------------------------ status

export function heavyQueueStatus(opts = {}) {
  const cfg = config(opts);
  let entries = [];
  let tickets = [];
  if (existsSync(cfg.dir)) ({ entries, tickets } = editSync(cfg.dir, (q, tk) => ({ entries: ordered(q.entries), tickets: [...tk.tickets] })));
  return {
    slots: cfg.slots,
    used: entries.filter((e) => e.state === "running").length,
    waiting: entries.filter((e) => e.state !== "running").length,
    entries,
    tickets,
  };
}

// AC-13: a normal entry's line is the same as before the lanes; a hotfix gets
// ` hotfix`, a requester with a pending request ` preempting <victim id>`, a
// victim ` preempt requested by <name>`; one `ticket …` line per valid ticket.
function renderStatus(st, warnMs) {
  const now = Date.now();
  const lines = [`heavy slots: ${st.slots} · used: ${st.used} · waiting: ${st.waiting}`];
  st.entries.forEach((e, i) => {
    const held = heldTooLong(e, warnMs, now) ? ` held ${heldLabel(warnMs)}` : "";
    const lane = e.lane === "hotfix" ? " hotfix" : "";
    const victim =
      e.state !== "running" ? st.entries.find((x) => x.state === "running" && x.preemptBy?.id === e.id && pidAlive(x.pid, x.pidStart)) : null;
    const preempting = victim ? ` preempting ${victim.id}` : "";
    const asked = e.preemptBy
      ? ` preempt requested by ${requesterName(e.preemptBy, st.entries.find((x) => x.id === e.preemptBy.id))}`
      : "";
    lines.push(`#${i + 1} ${e.state} ${e.worktree} ${e.kind} pid ${e.pid} ${fmtElapsed(elapsedOf(e, now))}${held}${lane}${preempting}${asked}`);
  });
  for (const t of st.tickets ?? []) {
    lines.push(`ticket ${t.worktree} ${t.kind} seq ${t.seq} expires in ${fmtElapsed(Math.max(0, isoTime(t.expiresAt) - now))}`);
  }
  return lines.join("\n");
}

// ----------------------------------------------------------- heavy running

const HEAVY_SCRIPTS = ["gate-mechanic.mjs", "gate-mutate.mjs"];
const isHook = (arg, name) => namesScript(arg, name);

// Whether `dir` is the top of a git tree: its `.git` is a directory (a
// checkout of its own) or a file whose `gitdir:` names a linked worktree's
// admin dir (`<common>/worktrees/<name>`, relative to `dir` when relative). A
// submodule's `.git` file points into `…/modules/<name>` instead: a submodule
// is part of the tree that holds it, not a tree of its own.
function isTreeTop(dir) {
  const dotGit = join(dir, ".git");
  let st;
  try {
    st = statSync(dotGit);
  } catch {
    return false;
  }
  if (st.isDirectory()) return true;
  let gitdir;
  try {
    gitdir = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dotGit, "utf8"))?.[1];
  } catch {
    return true;
  }
  if (!gitdir) return true;
  return basename(dirname(resolve(dir, gitdir))) === "worktrees";
}

// The tree a directory belongs to: the nearest ancestor that is a tree top
// (see isTreeTop). A prefix test is not enough: worktrees live INSIDE the
// main checkout (<main>/.claude/worktrees/<w>).
function owningTree(dir, memo) {
  if (memo.has(dir)) return memo.get(dir);
  const parent = dirname(dir);
  const tree = isTreeTop(dir) ? dir : parent === dir ? null : owningTree(parent, memo);
  memo.set(dir, tree);
  return tree;
}

// Whether a heavy step of the tree at `root` is alive: a process whose cwd is
// inside `root` and belongs to the same tree as `root` (owningTree: a linked
// worktree nested under `root` is another tree; a submodule of `root` is not),
// running gate-mechanic.mjs, gate-mutate.mjs or `heavy-slot.mjs run`. The
// Stop hook releases a stop while one runs.
export function heavyStepRunning(root) {
  const base = resolve(root);
  const memo = new Map();
  const mine = owningTree(base, memo) ?? base;
  for (const pid of procPids()) {
    if (pid === process.pid) continue;
    let argv;
    let cwd;
    try {
      argv = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean);
      cwd = readlinkSync(`/proc/${pid}/cwd`);
    } catch {
      continue;
    }
    if (cwd !== base && !cwd.startsWith(`${base}/`)) continue;
    if ((owningTree(cwd, memo) ?? base) !== mine) continue;
    const s = readStat(pid);
    if (!s || s.state === "Z") continue;
    // `wait-mem` counts only when node itself runs it: a wrapper that merely
    // carries the words in its own argv (perl, grep …) is not the step.
    const isNode = /^node(js)?(-?\d[\w.]*)?$/.test(basename(argv[0] ?? ""));
    for (let i = 1; i < argv.length; i++) {
      if (HEAVY_SCRIPTS.some((n) => isHook(argv[i], n))) return true;
      if (isHook(argv[i], "heavy-slot.mjs") && argv[i + 1] === "run") return true;
      if (isHook(argv[i], "heavy-slot.mjs") && argv[i + 1] === "wait-mem" && isNode) return true;
    }
  }
  return false;
}

// Ends every heavy step the tree at `root` has in the queue, waiting or
// running, and frees its slot (`wf.mjs bail`). The owner gets SIGTERM and
// releases by itself — command ended, entry removed; one that does not is
// killed with its command. The tree's tickets go too (AC-12): an item ended by
// `bail` keeps no place in the queue. Entries and tickets of other trees are
// never touched.
export function stopWorktreeSteps(root) {
  const cfg = config({ root });
  const hasQueue = existsSync(queueFile(cfg.dir));
  if (!hasQueue && !existsSync(ticketsFile(cfg.dir))) return 0;
  const worktree = heavyWorktreeRoot(cfg.root) ?? cfg.root;
  const notMine = (t) => t.worktree !== worktree;
  const dropTickets = () =>
    editSync(cfg.dir, (q, tk) => {
      tk.tickets = tk.tickets.filter(notMine);
    });
  const mine = hasQueue ? readQueue(cfg.dir).entries.filter((e) => e.worktree === worktree && e.pid !== process.pid && entryAlive(e)) : [];
  if (!mine.length) {
    dropTickets();
    return 0;
  }
  const signal = (e, sig) => {
    if (!pidAlive(e.pid, e.pidStart)) return;
    try {
      process.kill(e.pid, sig);
    } catch {
      /* already gone */
    }
  };
  for (const e of mine) signal(e, "SIGTERM");
  // The entry as the queue has it now: the command's group and scope are
  // recorded after the entry is made.
  const latest = () => {
    const now = readQueue(cfg.dir).entries;
    return mine.map((e) => now.find((x) => x.id === e.id) ?? e);
  };
  const end = Date.now() + cfg.killGraceMs + 5000;
  while (Date.now() < end && latest().some(entryAlive)) sleepSync(50);
  for (const e of latest().filter(entryAlive)) {
    signal(e, "SIGKILL");
    if (e.scope) {
      spawnSync(systemctlBin(), ["--user", "kill", "--signal=SIGKILL", e.scope], { stdio: "ignore", timeout: 10_000 });
    } else if (groupAlive(e.pgid, e.pgidStart)) {
      try {
        process.kill(-e.pgid, "SIGKILL");
      } catch {
        /* already gone */
      }
    }
  }
  const ids = new Set(mine.map((e) => e.id));
  editSync(cfg.dir, (q, tk) => {
    q.entries = q.entries.filter((e) => !ids.has(e.id));
    tk.tickets = tk.tickets.filter(notMine);
  });
  return mine.length;
}

// ---------------------------------------------------------------- the slot

// Every slot this process holds, for the SIGINT/SIGTERM handler.
const active = new Set();
let handlersOn = false;

function onSignal(sig) {
  const code = sig === "SIGINT" ? 130 : 143;
  const all = [...active];
  Promise.allSettled(all.map((h) => h.release(true))).finally(() => exitAfterFlush(code));
}
const onTerm = () => onSignal("SIGTERM");
const onInt = () => onSignal("SIGINT");

function register(h) {
  active.add(h);
  if (!handlersOn) {
    handlersOn = true;
    process.on("SIGTERM", onTerm);
    process.on("SIGINT", onInt);
  }
}

function unregister(h) {
  active.delete(h);
  if (!active.size && handlersOn) {
    handlersOn = false;
    process.off("SIGTERM", onTerm);
    process.off("SIGINT", onInt);
  }
}

// HEAVY_SLOT_ID names a running entry of this queue AND this process descends
// from (or is) its owner, checked with the owner's start time. A matching id
// alone — an exported env gone stale — never skips the queue.
function reentrantEntry(dir) {
  const id = process.env.HEAVY_SLOT_ID;
  if (!id) return null;
  const e = readQueue(dir).entries.find((x) => x.id === id && x.state === "running");
  if (!e || !Number.isInteger(e.pid)) return null;
  let pid = process.pid;
  for (let hops = 0; pid > 1 && hops < 256; hops++) {
    const s = readStat(pid);
    if (!s) return null;
    if (pid === e.pid) return s.start === e.pidStart ? e : null;
    pid = s.ppid;
  }
  return null;
}

// A reader that goes away (`… | head -1`) must not crash the owner: the sink
// closes, forwarding stops, and the owner keeps waiting for the command and
// releases normally. One sink (and one `error` listener) per stream.
const sinks = new Map();
function sink(stream) {
  let f = sinks.get(stream);
  if (!f) {
    f = { stream, open: true };
    stream.on("error", () => {
      f.open = false;
    });
    sinks.set(stream, f);
  }
  return f;
}

// Waits for the pipes after the exit, but never for a grandchild that keeps
// them open: 500 ms after `exit` the result is returned anyway.
function collect(child, { passthrough = false } = {}) {
  const out = [];
  const err = [];
  const toOut = passthrough ? sink(process.stdout) : null;
  const toErr = passthrough ? sink(process.stderr) : null;
  const pass = (f, d) => {
    if (!f?.open) return;
    try {
      f.stream.write(d);
    } catch {
      f.open = false;
    }
  };
  child.stdout?.on("data", (d) => {
    out.push(d);
    pass(toOut, d);
  });
  child.stderr?.on("data", (d) => {
    err.push(d);
    pass(toErr, d);
  });
  return new Promise((resolveRun) => {
    let done = false;
    let exit = { status: null, signal: null };
    const finish = () => {
      if (done) return;
      done = true;
      resolveRun({
        status: exit.status,
        signal: exit.signal,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    };
    child.once("error", (e) => {
      err.push(Buffer.from(`${e.message}\n`));
      exit = { status: 127, signal: null };
      finish();
    });
    child.once("exit", (code, signal) => {
      exit = { status: code, signal };
      setTimeout(finish, 500).unref();
    });
    child.once("close", (code, signal) => {
      exit = { status: code ?? exit.status, signal: signal ?? exit.signal };
      finish();
    });
  });
}

// The command's first process raises its own oom_score_adj and waits for the
// go on fd 3 — sent once the entry records its group and scope — then execs
// the command (same pid, so the group and scope are the command's).
const wrapScript = (oom) =>
  `read _ <&3 || exit 125; exec 3<&-; echo ${oom} > /proc/self/oom_score_adj 2>/dev/null; exec "$@"`;

// Parks the caller once the slot was released by a signal: the handler is
// about to exit the process, and nothing may start in the meantime.
const park = () => new Promise(() => {});

// Whether the command a slot started is still alive (its scope, else its group).
const commandRunning = (cmd) => Boolean(cmd) && (cmd.scope ? scopeAlive(cmd.scope) : groupAlive(cmd.pgid, cmd.pgidStart));

// `preempt` is the slot's preemption state (see withHeavySlot): once a valid
// request was seen, no command starts — every slot.run is refused.
function makeSlot(id, cfg, entryRef, isStopped, preempt, onMemKilled = null) {
  let n = 0;
  let current = null; // { pgid, pgidStart, scope } of the last command
  const refuse = () => {
    preempt.refused = true;
    return Promise.reject(new Error(PREEMPTED));
  };
  // One command, from the leftovers of the previous one to its result.
  async function start(cmd, args, runOpts) {
    // Leftovers of the previous command lose their tracking once the entry
    // points at the new one: end them first.
    if (current) await terminate(current, cfg.killGraceMs);
    if (preempt.request) return refuse();
    n += 1;
    const unit = `gated-heavy-${id}-${n}`;
    const contained = systemdAvailable();
    const wrapped = ["sh", "-c", wrapScript(oomScoreAdj()), "heavy-slot", cmd, ...args];
    const argv = contained
      ? [
          systemdRunBin(),
          "--user",
          "--scope",
          "--quiet",
          `--unit=${unit}`,
          "-p",
          `MemoryHigh=${cfg.memHigh}`,
          "-p",
          `MemoryMax=${cfg.memMax}`,
          "--",
          ...wrapped,
        ]
      : wrapped;
    const env = { ...(runOpts.env ?? process.env), HEAVY_SLOT_ID: id };
    const child = spawn(argv[0], argv.slice(1), {
      cwd: runOpts.cwd ?? cfg.root,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe", "pipe"],
    });
    const result = collect(child, runOpts);
    if (!child.pid) {
      current = null;
      return result;
    }
    current = { pgid: child.pid, pgidStart: pidStartOf(child.pid), scope: contained ? `${unit}.scope` : null };
    const mine = current; // this command, after a later start has replaced `current`
    entryRef.current = current;
    await edit(cfg.dir, (q) => {
      const e = q.entries.find((x) => x.id === id);
      if (e) Object.assign(e, current);
    });
    // A signal ended the slot before this command got its go (between
    // commands, or while it was being set up): it is still parked on
    // `read <&3` — end it instead of starting it off the queue.
    if (isStopped()) {
      await terminate(current, cfg.killGraceMs);
      await park();
    }
    // A preemption request seen while it was being set up: it never starts.
    if (preempt.request) {
      await terminate(current, cfg.killGraceMs);
      return refuse();
    }
    // AC-9: the scope's oom_kill before the command runs (its cgroup is
    // resolved now: it is gone from systemd once the command ends).
    const cg = mine.scope ? scopeCgroup(mine.scope) : "";
    const oomBefore = oomKillOf(cg);
    child.stdio[3]?.on("error", () => {});
    child.stdio[3]?.end("go\n");
    let timer = null;
    let timedOut = false;
    if (runOpts.timeout) {
      const cmdNow = current;
      timer = setTimeout(() => {
        timedOut = true;
        terminate(cmdNow, cfg.killGraceMs);
      }, runOpts.timeout);
    }
    // The scope's cgroup is removed once its last process exits: sample its
    // oom_kill while it runs and keep the highest reading.
    let oomAfter = oomBefore;
    const sample = () => {
      oomAfter = Math.max(oomAfter, oomKillOf(cg));
    };
    const sampler = cg ? setInterval(sample, cfg.pollMs) : null;
    sampler?.unref();
    let res;
    try {
      res = await result;
    } finally {
      if (timer) clearTimeout(timer);
      if (sampler) clearInterval(sampler);
    }
    sample();
    const byQueue = timedOut || isStopped() || Boolean(preempt.request) || preempt.killed;
    // The unit's own record of an OOM kill counts as the count going up; its
    // end is waited for only when it can change the verdict.
    const end = mine.scope ? await scopeEnd(mine.scope, !byQueue && res.status !== 0 ? SCOPE_SETTLE_MS : 0) : null;
    if (end?.result === "oom-kill") oomAfter = Math.max(oomAfter, oomBefore + 1);
    if (onMemKilled && heavyMemKilled({ status: res.status, signal: res.signal, oomBefore, oomAfter, byQueue })) {
      // A scope still stopping keeps what ignores the stop: end it, then reset the unit.
      if (end && SCOPE_RUNNING.has(end.active)) {
        await terminate(mine, cfg.killGraceMs);
        await scopeEnd(mine.scope, SCOPE_SETTLE_MS);
      }
      await onMemKilled();
      await park();
    }
    return res;
  }
  return {
    id,
    reentrant: false,
    async run(cmd, args = [], runOpts = {}) {
      if (preempt.request) return refuse();
      // R-5: a command counts as ended by a preemption only while its
      // slot.run is pending — a stray child left by a command that already
      // returned is not unfinished work (the release reaps it).
      preempt.inRun += 1;
      try {
        return await start(cmd, args, runOpts);
      } finally {
        preempt.inRun -= 1;
      }
    },
  };
}

// Reentrant: the caller's slot, group and scope. The command runs as a plain
// child; the entry is not touched.
function reentrantSlot(id, cfg) {
  return {
    id,
    reentrant: true,
    async run(cmd, args = [], runOpts = {}) {
      const child = spawn(cmd, args, {
        cwd: runOpts.cwd ?? cfg.root,
        env: { ...(runOpts.env ?? process.env), HEAVY_SLOT_ID: id },
        stdio: ["ignore", "pipe", "pipe"],
      });
      const result = collect(child, runOpts);
      let timer = null;
      if (runOpts.timeout && child.pid) {
        timer = setTimeout(async () => {
          try {
            child.kill("SIGTERM");
          } catch {
            /* gone */
          }
          await sleep(cfg.killGraceMs);
          if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        }, runOpts.timeout);
        timer.unref?.();
      }
      try {
        return await result;
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
  };
}

// The memory check of one admission: { admit, free, limit }. Meminfo unreadable
// or no limit → admit (the warning goes out once per process); read again at
// every poll. The reservation counts the running entries admitted < 60 s ago.
function memoryGate(entries, cfg) {
  const info = heavyReadMemInfo(readMemInfoText());
  const limit = heavyMemLimit({ memTotal: info.total, memMax: gigs(cfg.memMax) * 2 ** 30 });
  if (info.available === null || limit === null) {
    if (!memSkipWarned) {
      memSkipWarned = true;
      process.stderr.write("heavy: cannot read meminfo — memory check skipped\n");
    }
    return { admit: true };
  }
  const now = Date.now();
  const recent = entries.filter((e) => e.state === "running" && now - msOf(e.startedAt) < MEM_RESERVE_MS).length;
  return { ...heavyMemAdmit({ available: info.available, limit, recent }), limit };
}

function waitLine(q, me, warnMs) {
  const now = Date.now();
  const order = ordered(q.entries);
  const at = order.findIndex((e) => e.id === me.id);
  const ahead = at > 0 ? order[at - 1] : null;
  const pos = order.filter((e) => e.state !== "running").findIndex((e) => e.id === me.id) + 1;
  if (!ahead) return `heavy: #${pos} in queue`;
  const held = heldTooLong(ahead, warnMs, now) ? ` — held ${heldLabel(warnMs)}` : "";
  return `heavy: #${pos} in queue, behind ${basename(ahead.worktree ?? "?")} (${ahead.kind}, ${fmtElapsed(elapsedOf(ahead, now))})${held}`;
}

// The grace a waiting `incident` hotfix gives before asking for a preemption:
// the caller's own (a test seam), else the config file as it is now.
const preemptGraceMs = (cfg, opts) => opts.preemptGraceMs ?? heavyConfig({ dir: cfg.dir }).preemptGraceMinutes * 60_000;

// The owner of a running entry reads the requests made on it, once per poll,
// while it holds the slot. A request is validated in the edit that reads it
// (applyEdit drops one whose requester is gone or no longer waits). On a valid
// one: no command starts any more, and the command running now is ended.
function watchPreemption(cfg, id, entryRef, preempt, isStopped) {
  let on = true;
  let timer = null;
  let wake = null;
  const nap = () =>
    new Promise((r) => {
      wake = r;
      timer = setTimeout(r, cfg.pollMs);
    });
  const loop = (async () => {
    while (on && !preempt.request && !isStopped()) {
      await nap();
      if (!on || isStopped()) break;
      let req = null;
      try {
        req = await edit(cfg.dir, (q) => {
          const me = q.entries.find((e) => e.id === id);
          if (!me?.preemptBy) return null;
          return { by: me.preemptBy.id, name: requesterName(me.preemptBy, q.entries.find((e) => e.id === me.preemptBy.id)) };
        });
      } catch {
        req = null;
      }
      if (!req || !on) continue;
      preempt.request = req;
      // Only a command whose slot.run is still pending is unfinished work;
      // a stray child of one that already returned is left to the release.
      const cmd = entryRef.current;
      if (preempt.inRun > 0 && commandRunning(cmd)) {
        preempt.killed = true;
        await terminate(cmd, cfg.killGraceMs);
      }
    }
  })();
  return {
    async stop() {
      on = false;
      clearTimeout(timer);
      wake?.();
      await loop;
    },
  };
}

// Puts back what a Stryker killed with the command left in the tree (the
// gate-mutate in the slot, or under it). Loaded only when needed: gate-mutate
// imports this module.
async function restoreTree(root) {
  try {
    const { restoreAfterPreempt } = await import("./gate-mutate.mjs");
    restoreAfterPreempt(root);
  } catch (e) {
    process.stderr.write(`heavy: the tree could not be restored after the preemption: ${e.message}\n`);
  }
  // The source an LLM mutant run (llm-mutants.mjs) left mutated when it was
  // killed with the slot: its commands are over, so the owner is not waited for.
  try {
    const { recoverBackup } = await import("./llm-mutants.mjs");
    recoverBackup(root, { force: true });
  } catch (e) {
    process.stderr.write(`heavy: the LLM mutant backup could not be restored after the preemption: ${e.message}\n`);
  }
}

// An `e2e` under a parent slot (AC-5): no entry and no second slot — the
// parent's is the one held — but the worktree's compose project is still
// held one run at a time. It waits while another e2e of its worktree holds it
// (a running `e2e` entry other than the parent itself, or a live claim), takes
// a claim in the very edit that finds it free, runs `fn`, and gives the claim
// back. A direct `e2e` entry of the worktree waits for the claim the same way
// (heavyNextAdmissible). The wait takes no slot, so it cannot deadlock with
// the parent's; a claim whose process died is dropped by the next edit.
async function withE2eClaim(cfg, parent, fn) {
  const worktree = heavyWorktreeRoot(cfg.root) ?? cfg.root;
  const claim = { id: randomBytes(4).toString("hex"), worktree, pid: process.pid, pidStart: pidStartOf(process.pid), at: null };
  let lastNotice = -Infinity;
  for (;;) {
    const taken = await edit(cfg.dir, (q, _tk, cl) => {
      const others = q.entries.filter((e) => e.id !== parent.id);
      if (e2eBusy(others, cl.claims).has(worktree)) return false;
      claim.at = new Date().toISOString();
      cl.claims.push(claim);
      return true;
    });
    if (taken) break;
    if (Date.now() - lastNotice >= cfg.noticeMs) {
      lastNotice = Date.now();
      process.stderr.write(`heavy: waiting for the e2e running in this worktree (${basename(worktree)}) to end\n`);
    }
    await sleep(cfg.pollMs);
  }
  try {
    return await fn();
  } finally {
    await edit(cfg.dir, (_q, _tk, cl) => {
      cl.claims = cl.claims.filter((c) => c.id !== claim.id);
    });
  }
}

export async function withHeavySlot(kind, fn, opts = {}) {
  if (!KINDS.has(kind)) throw new Error(`heavy: unknown kind ${kind}`);
  const cfg = config(opts); // throws "heavy: cannot resolve git common dir" before anything is made

  const parent = reentrantEntry(cfg.dir);
  if (parent) {
    if (kind !== "e2e") return fn(reentrantSlot(parent.id, cfg));
    return withE2eClaim(cfg, parent, () => fn(reentrantSlot(parent.id, cfg)));
  }

  const top = heavyWorktreeRoot(cfg.root);
  const worktree = top ?? cfg.root;
  // AC-2: the lane is fixed when the entry is made; it never changes after.
  const { lane, hotfixKind } = laneOfTree(top);
  const branch = git(cfg.root, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const id = `${process.pid.toString(36)}${randomBytes(4).toString("hex")}`;
  const entryRef = { current: null };
  // request: { by, name } once a valid request was seen; killed / refused: a
  // command was ended, or a slot.run refused, because of it (R-5); inRun: the
  // slot.run calls still pending.
  const preempt = { request: null, killed: false, refused: false, inRun: 0 };
  let stopped = false;
  let released = null;
  let mySeq = null;
  let admitted = false; // the entry reached `running`: the caller may have something up
  // The caller's own cleanup (opts.onTeardown), after the current command is
  // ended and before the entry leaves the queue; a failure is only reported.
  const teardown = async (reason) => {
    if (typeof opts.onTeardown !== "function") return;
    try {
      await opts.onTeardown(reason);
    } catch (e) {
      process.stderr.write(`heavy: teardown warning: ${e.message}\n`);
    }
  };
  const handle = {
    release(bySignal = false) {
      if (!released)
        released = (async () => {
          stopped = true;
          await terminate(entryRef.current, cfg.killGraceMs);
          if (bySignal && admitted) await teardown("signal");
          await edit(cfg.dir, (q) => {
            q.entries = q.entries.filter((e) => e.id !== id);
          });
        })();
      return released;
    },
  };
  // AC-10: the release of a preempted owner — the command is dead, the tree is
  // put back, and ONE edit removes the entry and leaves the ticket with the
  // entry's original seq.
  const releaseByPreemption = async () => {
    await terminate(entryRef.current, cfg.killGraceMs);
    await restoreTree(worktree);
    await teardown("preempted");
    await edit(cfg.dir, (q, tk) => {
      const me = q.entries.find((e) => e.id === id);
      q.entries = q.entries.filter((e) => e.id !== id);
      const at = Date.now();
      tk.tickets.push({
        worktree,
        kind,
        seq: me?.seq ?? mySeq,
        preemptedAt: new Date(at).toISOString(),
        expiresAt: new Date(at + HEAVY_TICKET_TTL_MS).toISOString(),
        by: preempt.request.by,
      });
    });
  };
  // AC-9: a command the kernel killed for memory ends the slot like a
  // preemption does (leftovers, tree, entry) — without a ticket — and the
  // process exits HEAVY_MEM_KILLED_EXIT: the caller never sees it.
  const releaseByMemory = async () => {
    if (released) await park(); // a signal got there first: its handler exits
    released = (async () => {
      await terminate(entryRef.current, cfg.killGraceMs);
      await restoreTree(worktree);
      await teardown("memory");
      await edit(cfg.dir, (q) => {
        q.entries = q.entries.filter((e) => e.id !== id);
      });
    })();
    await released;
    process.stderr.write(`heavy: killed by memory pressure (${kind}) — run heavy-slot.mjs wait-mem in the background, then the same command\n`);
    await exitAfterFlush(HEAVY_MEM_KILLED_EXIT);
  };
  register(handle);
  let watch = null;
  try {
    await edit(cfg.dir, (q, tk) => {
      // AC-11: a valid ticket of this worktree and kind gives the entry its
      // original seq back, consumed in this very edit.
      const now = Date.now();
      const at = tk.tickets.findIndex((t) => t.worktree === worktree && t.kind === kind && isoTime(t.expiresAt) > now);
      const ticket = at === -1 ? null : tk.tickets.splice(at, 1)[0];
      if (!ticket) q.seq += 1;
      mySeq = ticket ? ticket.seq : q.seq;
      q.entries.push({
        id,
        seq: mySeq,
        worktree,
        branch: branch && branch !== "HEAD" ? branch : null,
        kind,
        lane,
        hotfixKind,
        pid: process.pid,
        pidStart: pidStartOf(process.pid),
        pgid: null,
        pgidStart: null,
        scope: null,
        state: "waiting",
        enqueuedAt: new Date().toISOString(),
        startedAt: null,
        ...(ticket ? { preemptedAt: ticket.preemptedAt } : {}),
      });
    });

    let lastNotice = -Infinity;
    let shownMem = null;
    for (;;) {
      if (stopped) await park(); // the signal handler exits the process
      let memLine = null;
      const r = await edit(cfg.dir, (q, _tk, cl) => {
        let me = q.entries.find((e) => e.id === id);
        if (!me) return { started: false, line: null };
        const running = q.entries.filter((e) => e.state === "running").length;
        // AC-52.b: the limit in force NOW — a waiter never keeps the value it
        // read when it joined the queue.
        const limit = slotLimit(cfg, opts);
        let memoryWait = false;
        if (running < limit && heavyNextAdmissible(q.entries, cl.claims) === id) {
          const gate = memoryGate(q.entries, cfg);
          if (gate.admit) {
            me.state = "running";
            me.startedAt = new Date().toISOString();
            return { started: true };
          }
          memoryWait = true;
          const pos = ordered(q.entries).filter((e) => e.state !== "running").findIndex((e) => e.id === id) + 1;
          memLine = `heavy: #${pos} in queue, waiting for memory (${gibText(Math.max(0, gate.free))}G free, need ${gibText(gate.limit)}G)`;
        }
        // AC-8: an `incident` hotfix past the grace asks the victim to yield.
        if (me.lane === "hotfix" && me.hotfixKind === "incident") {
          const victimId = heavyPreemptVictim(q.entries, id, {
            now: Date.now(),
            graceMs: preemptGraceMs(cfg, opts),
            slots: limit,
            memoryWait,
            claims: cl.claims,
          });
          const victim = victimId === null ? null : q.entries.find((e) => e.id === victimId);
          if (victim) {
            const asked = new Date().toISOString();
            victim.preemptBy = { id, branch: me.branch ?? null, at: asked };
            me.preemptRequestedAt = asked;
          }
        }
        return { started: false, line: waitLine(q, me, cfg.warnMs), memLine };
      });
      if (r.started) break;
      if (r.memLine) {
        if (r.memLine !== shownMem) {
          shownMem = r.memLine;
          process.stderr.write(`${r.memLine}\n`);
        }
        await sleep(cfg.pollMs);
        continue;
      }
      shownMem = null;
      if (r.line && Date.now() - lastNotice >= cfg.noticeMs) {
        lastNotice = Date.now();
        process.stderr.write(`${r.line}\n`);
      }
      await sleep(cfg.pollMs);
    }
    admitted = true;
    if (stopped) await park(); // the signal landed right after the slot was granted
    watch = watchPreemption(cfg, id, entryRef, preempt, () => stopped);
    let value;
    let failure = null;
    try {
      value = await fn(makeSlot(id, cfg, entryRef, () => stopped, preempt, releaseByMemory));
    } catch (e) {
      failure = { e };
    }
    await watch.stop();
    // R-5: 75 only when the request cost something — a command ended or a
    // slot.run refused. Seen after the last slot.run, finished work wins.
    if (preempt.request && (preempt.killed || preempt.refused)) {
      if (released) await park(); // a signal got there first: its handler exits
      released = releaseByPreemption();
      await released;
      process.stderr.write(`heavy: preempted by hotfix ${preempt.request.name}, requeued\n`);
      // Never returns nor throws to the caller: the process ends here.
      await exitAfterFlush(HEAVY_PREEMPTED_EXIT);
    }
    if (failure) throw failure.e;
    return value;
  } finally {
    if (watch) await watch.stop();
    await handle.release();
    unregister(handle);
  }
}

// --------------------------------------------------------------------- CLI

// The source files of the registry's packages changed against HEAD that carry
// a Stryker mutation switch: an instrumented tree with no backup to put back.
// Changed = tracked and modified, or new and untracked but not ignored —
// gate-mutate photographs with `add -A` and mutates new sources in place.
// NUL-separated and never quoted, so a non-ASCII path is read as written.
function instrumentedSources(top) {
  const found = new Set();
  const paths = (args) => {
    const r = spawnSync("git", ["-c", "core.quotePath=false", ...args], { cwd: top, encoding: "utf8" });
    return r.status === 0 ? r.stdout.split("\0").filter(Boolean) : [];
  };
  for (const { dir } of loadPackages(top).entries) {
    const changed = [
      ...paths(["diff", "--name-only", "-z", "HEAD", "--", `${dir}/`]),
      ...paths(["ls-files", "-z", "--others", "--exclude-standard", "--", `${dir}/`]),
    ];
    for (const rel of changed) {
      if (!/\.(js|mjs|cjs|ts|tsx|jsx)$/.test(rel) || /(^|\/)(node_modules|\.stryker-tmp)\//.test(rel)) continue;
      try {
        if (readFileSync(join(top, rel), "utf8").includes("stryMutAct_")) found.add(rel);
      } catch {
        /* deleted */
      }
    }
  }
  return [...found];
}

// `wait-mem --step <passo>` (AC-4/AC-5): after a heavy step died for memory,
// leave the tree clean and wait until the memory is back; 0 = run again.
async function waitMem(args) {
  const err = (t) => process.stderr.write(`${t}\n`);
  if (args.length !== 2 || args[0] !== "--step" || !MEM_STEPS.has(args[1])) {
    err(USAGE);
    return 2;
  }
  const step = args[1];
  const top = heavyWorktreeRoot(process.cwd()) ?? process.cwd();
  const item = readState(top);
  if (!item?.stage || item.stage === "specs" || item.stage === "done") {
    err("heavy: no active pipeline item");
    return 2;
  }
  const resumed = `heavy: ${step} was already resumed once after a memory kill — end the run with wf.mjs bail`;
  if (heavyMemResumed(top, step)) {
    err(resumed);
    return 4;
  }
  stopWorktreeSteps(top);
  await restoreTree(top);
  const { liveRuns } = await import("./gate-mutate.mjs");
  const live = liveRuns(top, loadPackages(top).entries);
  if (live.length) {
    err(`heavy: a gate-mutate run is live — ${live.map((l) => l.pkg).join(", ")}`);
    return 2;
  }
  const dirty = instrumentedSources(top);
  if (dirty.length) {
    err(`heavy: instrumented source without backup: ${dirty.slice(0, 10).join(", ")}${dirty.length > 10 ? ` (+${dirty.length - 10} more)` : ""}`);
    return 2;
  }
  const cfg = config({ root: top });
  const hc = heavyConfig({ dir: cfg.dir });
  const meminfo = process.env.HEAVY_MEMINFO || "/proc/meminfo";
  const read = () => {
    try {
      return heavyReadMemInfo(readFileSync(meminfo, "utf8"));
    } catch {
      return { total: null, available: null };
    }
  };
  const limit = heavyMemLimit({ memTotal: read().total, memMax: gigs(hc.memMax) * 2 ** 30 });
  if (limit === null) {
    err("heavy: cannot read meminfo");
    return 2;
  }
  const code = await heavyWaitForMemory({
    read,
    now: () => performance.now(), // monotonic (AC-3): a wall-clock jump is not time waited
    sleep,
    limit,
    ceilingMs: hc.waitCeilingHours * 3_600_000,
    ceilingHours: hc.waitCeilingHours,
    pollMs: cfg.pollMs,
    write: (t) => process.stderr.write(t),
  });
  if (code !== 0) return code;
  if (!heavyMemResume(top, { step }).registered) {
    err(resumed);
    return 4;
  }
  return 0;
}

async function cli(argv) {
  const [sub, ...rest] = argv;
  if (sub === "status" && rest.length === 0) {
    const cfg = config({});
    process.stdout.write(renderStatus(heavyQueueStatus({}), cfg.warnMs) + "\n");
    return 0;
  }
  if (sub === "config" && rest.length === 0) {
    process.stdout.write(JSON.stringify(heavyConfig({})) + "\n");
    return 0;
  }
  if (sub === "config-question") {
    if (rest.length !== 2) throw new Error(`usage: ${gcli("heavy-slot")} config-question <key> <value>`);
    process.stdout.write(JSON.stringify(configQuestion(rest[0], rest[1], {})) + "\n");
    return 0;
  }
  if (sub === "wait-mem") return waitMem(rest);
  if (sub === "run" && rest[0] === "--" && rest.length >= 2) {
    const [cmd, ...args] = rest.slice(1);
    let res = null;
    await withHeavySlot("run", async (slot) => {
      res = await slot.run(cmd, args, { cwd: process.cwd(), passthrough: true });
    });
    if (res.status !== null) return res.status;
    return 128 + ((res.signal && osConstants.signals[res.signal]) || 1);
  }
  process.stderr.write(`${USAGE}\n`);
  return 2;
}

// `run` released its slot before cli() returns: waiting here for a slow reader
// of the forwarded output never holds the queue.
import { runAsMain } from './run-as-main.mjs';
const mainArgv1 = process.argv[1];
const mainUrl = import.meta.url;
if (runAsMain(mainArgv1, mainUrl)) {
  cli(process.argv.slice(2)).then(
    (code) => exitAfterFlush(code),
    (e) => {
      process.stderr.write(`${e.message}\n`);
      return exitAfterFlush(1);
    }
  );
}
