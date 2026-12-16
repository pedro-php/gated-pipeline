#!/usr/bin/env node
// gate-mutate — the mechanical backwards proof. From gate round 2 on, runs
// Stryker over exactly the lines the previous round's fixes changed in the
// source of every package of the registry (packages.mjs: the apps and each
// packages/<nome>/). A mutant that survives means no test notices when that
// fix line is broken: the test pins nothing.
//
//   node .claude/hooks/gate-mutate.mjs            # run; exit 0 clean, 1 unjustified survivor in a risk-axis file, 2 mechanical failure (incl. Survived with testsCompleted 0 after the --disableBail phantom retry)
//   node .claude/hooks/gate-mutate.mjs --dry-run  # print the plan only
//   node .claude/hooks/gate-mutate.mjs --pending  # fix window base → working tree, no drift guard (gate-convergence-v2 AC-1); incremental after the first
//
// Sampling (pipeline-examples-autonomy AC-57): in files with no risk axis a
// package with more than mutateSample / 2 changed lines has only that many
// mutated, drawn by a seed made of the window tree and the package name. A
// risk-axis file is always mutated whole. What was drawn is recorded beside
// the report (SAMPLE_FILE).
//
// Incremental premutate (feature mutate-only-what-changed): only the first
// `--pending` of a window mutates it whole. The next ones, while the record
// (`state.gate.premutate`) is of the same round, base and rewind count, hand
// Stryker only the lines changed since the record's tree, the previous
// survivors and the dead mutants the change touched. A sample never draws out
// the survivors nor the touched dead spans (with up to EDGE_KEEP_MAX lines
// added at each edge); every other verdict is carried from the previous
// report, merged into mutation.json beside the mark CARRY_FILE (sha256-bound
// to that report, written last). Nothing changed outside docs/: no Stryker,
// the record's survivors classified again. The output says
// `fullRun: { reason }` or `incremental: { baseTree, remutated, carried[,
// reset] }`. Accepted risks: a carried dead mutant is not re-proven against
// changes outside the remutated lines, and a new node that starts on a
// carried line is mutated only by a full run of the window.
//
// A survivor is justified only by `path:line` under `## Equivalent mutants`
// in the item doc, with the reason the mutation cannot change behaviour. An
// unjustified survivor in a file with no risk axis is a warning, never a failure.
// GATE_STRYKER_CMD (a node script) replaces the Stryker binary — tests only.

import { cli as gcli, cliShort as gcliShort, engineEnv } from "./plugin-root.mjs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve, relative, isAbsolute, posix, sep, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { findRoot, readState, writeState, stateDir, baseOf } from "./state.mjs";
import { riskAxes, fileReader, forkGit, runGit } from "./risk-paths.mjs";
import {
  diffLines,
  subDiffLines,
  sectionTokens,
  readItemDoc,
  docAt,
  codeDocs,
  driftReport,
  isNewJustification,
  snapshotTree,
  mapOldLine,
  mapNewLine,
  windowFrom,
  forkBase,
  headNow,
  baseAt,
} from "./gate-diff.mjs";
import { withHeavySlot, withLockSync, heavyConfig, pidAlive, pidStartOf } from "./heavy-slot.mjs";
import { strykerChildEnv, lineCapMode, LINE_CAP_FILE } from "./stryker-gate-options.mjs";
import { commandProgram, entryOf, hookRegistry, loadPackages } from "./packages.mjs";
import { mkdtempSync as mkTempDir } from "node:fs";
import { tmpdir } from "node:os";
import { exitAfterFlush } from "./exit-after-flush.mjs";
import { progressShadows, schemaIdentity } from "./stryker-progress-reporter.mjs";
import { L } from "./locale.mjs";

// Which lines get mutated (feature pipeline-pl-1-33, PL-20). Round 1 mutates
// the WHOLE change against its fork point, so a test that pins nothing is
// caught before any judge spends a round on it; rounds ≥2 mutate only what the
// previous round's fixes changed.
export function mutationPair(state, base) {
  const gate = state?.gate || { round: 0, snapshots: [] };
  const round = gate.round || 0;
  if (round === 1 && base && gate.snapshots[0]) return { round, from: base, to: gate.snapshots[0], whole: true };
  if (round < 2) return { round, from: null, to: null, whole: false };
  return { round, from: gate.snapshots[round - 2], to: gate.snapshots[round - 1], whole: false };
}

// gate-convergence-v2 AC-1: the base of the `--pending` window. Same rule as
// mutationPair's rounds ≥1, but round 0 diffs from the fork point (recomputed
// every call — the fixer's own change is not counted twice as base moves).
export function pendingBase(state, root) {
  const gate = state?.gate || { round: 0, snapshots: [] };
  const round = gate.round || 0;
  return { round, from: round === 0 ? forkPoint(root) : gate.snapshots[round - 1] };
}

function forkPoint(root) {
  const r = spawnSync("git", ["merge-base", "HEAD", baseOf(root)], { cwd: root, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

// Fix gate-followups (AC-12): the bases of the window's two sides, for the
// base rule of gate-diff (windowFrom), with the HEAD each side recorded (gate
// round 2: it lets the branch reflog name the item's commits). `--pending`
// from round 1 on: the open round's photograph (`gate.bases[round-1]`,
// `gate.heads[round-1]`) to the working tree, whose base and HEAD are those of
// now. Rounds ≥ 2: position round-2 → round-1. Round 0 and round 1's
// whole-change window keep no base (the plain comparison).
function windowBases(state, { pending, round, now, head }) {
  const bases = state?.gate?.bases;
  const heads = state?.gate?.heads;
  if (pending)
    return {
      fromBase: round >= 1 ? baseAt(bases, round - 1) : null,
      toBase: now,
      fromHead: round >= 1 ? baseAt(heads, round - 1) : null,
      toHead: head,
    };
  if (round >= 2)
    return {
      fromBase: baseAt(bases, round - 2),
      toBase: baseAt(bases, round - 1),
      fromHead: baseAt(heads, round - 2),
      toHead: baseAt(heads, round - 1),
    };
  return { fromBase: null, toBase: null, fromHead: null, toHead: null };
}
export const REPORT = "reports/mutation/mutation.json";
// The raw report of the phantom retry, kept beside the merged REPORT
// (fix gate-mutate-phantom-rerun).
export const RETRY_REPORT = "reports/mutation/mutation-phantom-retry.json";
export const EQUIVALENT_SECTION = L("heading.equivMutants");
// What a sampled run drew — JSON beside the package's report, keyed by the
// window tree. summary-facts reads it.
export const SAMPLE_FILE = "reports/mutation/gate-sample.json";
// Stryker's mutant count is unknown before it runs: the unit drawn is the
// changed line, at this many mutants a line.
const MUTANTS_PER_LINE = 2;

// ---------------------------------------------------------------- sampling

// A deterministic generator for one seed (mulberry32 over a sha256 of it).
function seededRandom(seed) {
  let a = createHash("sha256").update(String(seed)).digest().readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// `size` items of `lines`, drawn without repetition by `seed` and returned in
// their original order. The same list and seed always draw the same items.
export function sampleLines(lines, size, seed) {
  const n = lines.length;
  const k = Math.max(0, Math.floor(size));
  if (k >= n) return [...lines];
  const idx = Array.from({ length: n }, (_, i) => i);
  const rand = seededRandom(seed);
  for (let i = 0; i < k; i++) {
    const j = i + Math.floor(rand() * (n - i));
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  return idx
    .slice(0, k)
    .sort((x, y) => x - y)
    .map((i) => lines[i]);
}

const oneDecimal = (x) => Math.round(x * 10) / 10;
// The sample's mutation score, in %, one decimal; null with no mutant.
export function sampleScore(killed, total) {
  return total > 0 ? oneDecimal((killed / total) * 100) : null;
}
// The 95% margin of that score, in percentage points: 1.96 × √(p(1−p)/n).
export function sampleMargin(killed, total) {
  if (!(total > 0)) return null;
  const p = killed / total;
  return oneDecimal(1.96 * Math.sqrt((p * (1 - p)) / total) * 100);
}

const splitRange = (r) => {
  const cut = r.lastIndexOf(":");
  const [first, last] = r.slice(cut + 1).split("-").map(Number);
  return { file: r.slice(0, cut), first, last: last ?? first };
};
// Every `file:line` a list of `file:a-b` ranges covers, once, in order.
export function rangeLines(ranges) {
  const out = new Set();
  for (const r of ranges) {
    const { file, first, last } = splitRange(r);
    for (let n = first; n <= last; n++) out.add(`${file}:${n}`);
  }
  return [...out];
}
// `file:line` entries back into ranges, merging neighbours of one file.
export function linesToRanges(lines) {
  const out = [];
  let cur = null;
  for (const l of lines) {
    const cut = l.lastIndexOf(":");
    const file = l.slice(0, cut);
    const n = Number(l.slice(cut + 1));
    if (cur && cur.file === file && n === cur.last + 1) cur.last = n;
    else out.push((cur = { file, first: n, last: n }));
  }
  return out.map((r) => `${r.file}:${r.first}-${r.last}`);
}

// AC-57: the ranges one package hands Stryker. `ranges` are package-relative;
// `hasAxis(file)` tells a risk-axis file, whose ranges are never touched.
// `sampling` is null when nothing was drawn.
export function samplePlan(ranges, { mutateSample, seed, hasAxis }) {
  // AC-57.h: a draw is never of zero lines — an empty `--mutate` list would
  // let Stryker fall back to its default, the whole package.
  const size = Math.max(1, Math.floor((mutateSample ?? 0) / MUTANTS_PER_LINE));
  const risky = ranges.filter((r) => hasAxis(splitRange(r).file));
  const population = rangeLines(ranges.filter((r) => !hasAxis(splitRange(r).file)));
  if (!mutateSample || population.length <= size) return { ranges, sampling: null };
  const lines = sampleLines(population, size, seed);
  const drawn = new Set(lines);
  // What the draw left out.
  const leftOut = population.filter((l) => !drawn.has(l));
  return { ranges: [...risky, ...linesToRanges(lines)], sampling: { population: population.length, sampled: lines.length, lines, leftOut } };
}

// What SAMPLE_FILE holds for one draw. `lines` stay package-relative (what
// Stryker was handed); `leftOut` is repo-relative, ready to be predicted from.
function sampleRecord(tree, pkg, d) {
  return { tree, pkg, population: d.population, sampled: d.sampled, lines: d.lines, leftOut: (d.leftOut ?? []).map((l) => `${pkg}/${l}`) };
}

// ------------------------------------------------- incremental premutate
// feature mutate-only-what-changed: from the second `--pending` of a window on,
// Stryker gets only what changed since the previous premutate's tree, the
// previous survivors and the dead mutants the change touched; every other
// verdict is carried from the previous report. The proof of the whole window
// at once exists only on its first premutate: the window stays covered, by
// the sum of the runs. Accepted risk: a carried dead mutant may have come back
// to life through a change outside the remutated lines.

// The mark beside each package's report: `{ tree, from, round, mutateSample,
// mutated, leftOut, report }`. It exists only while it describes the
// mutation.json next to it (`report` = sha256 of its bytes).
export const CARRY_FILE = "reports/mutation/gate-carry.json";
// Beside a report whose Stryker ran with the line cap on (stryker-line-cap.mjs); gone after an uncapped run.
export const LINE_CAP_MARK = "reports/mutation/gate-capped.json";

const SHA = /^[0-9a-f]{40}$/;
const isSha = (v) => typeof v === "string" && SHA.test(v);
const isCount = (v) => Number.isInteger(v) && v >= 0;
const isPlain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
// A `file:a-b` range with 1 ≤ a ≤ b, as `--mutate` takes it.
const RANGE = /^(.+):(\d+)-(\d+)$/;

// AC-1: why this `--pending` run must be full, judged by the previous record
// (`state.gate.premutate`) against the current window `{ round, from, rewinds }`;
// null = incremental. Only a valid sha of the record ever reaches git.
// Fix gate-followups (AC-12, D9): a window under the base rule also carries
// `toBase`, the fork point of now; a record made with another destination base
// (`result.toBase`; none recorded = null) is `base-moved` — the window was
// rebased since, and verdicts from before a merge are never carried. A window
// without `toBase` (no base for its photograph) is judged as before.
export function fullRunReason(previous, current) {
  if (previous === null || previous === undefined) return "no-record";
  if (!isPlain(previous)) return "previous-unreadable";
  if (previous.exit === 2) return "previous-exit-2";
  const r = previous.result;
  if (
    !isPlain(r) ||
    !isSha(previous.tree) ||
    !isSha(r.from) ||
    !isCount(previous.round) ||
    !isCount(previous.rewinds) ||
    (previous.exit !== 0 && previous.exit !== 1)
  )
    return "previous-unreadable";
  const now = isPlain(current) ? current : {};
  if (previous.round !== now.round) return "other-round";
  if (r.from !== now.from) return "other-base";
  if (previous.rewinds !== now.rewinds) return "rewind";
  if (now.toBase !== undefined && (r.toBase ?? null) !== now.toBase) return "base-moved";
  return null;
}

// A list of `file:a-b` ranges as { file → [[a, b], …] }, or null when any
// entry is not one.
function rangeIntervals(list) {
  if (!Array.isArray(list)) return null;
  const byFile = new Map();
  for (const r of list) {
    const m = typeof r === "string" ? RANGE.exec(r) : null;
    if (!m) return null;
    const [a, b] = [Number(m[2]), Number(m[3])];
    if (!(a >= 1 && a <= b)) return null;
    if (!byFile.has(m[1])) byFile.set(m[1], []);
    byFile.get(m[1]).push([a, b]);
  }
  return byFile;
}

// Whether two interval maps share a line. Sorted by start, an interval
// overlaps the other side when that side's furthest end so far reaches it.
function intervalsMeet(x, y) {
  for (const [file, xs] of x) {
    const ys = y.get(file);
    if (!ys) continue;
    const all = [...xs.map((i) => [...i, 0]), ...ys.map((i) => [...i, 1])].sort((p, q) => p[0] - q[0]);
    const reach = [-Infinity, -Infinity];
    for (const [a, b, side] of all) {
      if (reach[1 - side] >= a) return true;
      reach[side] = Math.max(reach[side], b);
    }
  }
  return false;
}

const covers = (intervals, n) => (intervals ?? []).some(([a, b]) => n >= a && n <= b);

// Files whose change resets a package (AC-2): its own package.json or
// package-lock.json, and any test-runner or Stryker config in it.
const RESET_CONFIG = /^(jest|vite|vitest|stryker)[^/]*\.config\.[^/]*$/;

// AC-2: why one package (with a guarding test) loses its history, or null.
// `mark` is the text of its CARRY_FILE (null: none), `reportHash` the sha256 of
// its mutation.json (null: absent or not a report), `changed` the package's
// files in the diff from the base tree. A reset package goes back to its whole
// window, drawn as in a full run. `registry`: packages.mjs entries (default:
// this hook's repo), to tell the package's own package.json.
export function packageReset({ mark, reportHash, baseTree, from, mutateSample, changed, registry = null, strykerVersion: installedVersion = null, perLine = lineCapMode(process.env) }) {
  if (mark === null || mark === undefined) return "no-mark";
  let m;
  try {
    m = typeof mark === "string" ? JSON.parse(mark) : null;
  } catch {
    return "mark-corrupt";
  }
  if (!isPlain(m)) return "mark-corrupt";
  const mutated = rangeIntervals(m.mutated);
  const leftOut = rangeIntervals(m.leftOut);
  if (
    !isSha(m.tree) ||
    !isSha(m.from) ||
    !isCount(m.round) ||
    !isCount(m.mutateSample) ||
    !mutated ||
    !leftOut ||
    intervalsMeet(mutated, leftOut) ||
    typeof m.report !== "string" ||
    !/^[0-9a-f]{64}$/.test(m.report)
  )
    return "mark-corrupt";
  if (m.tree !== baseTree || m.from !== from) return "mark-stale";
  if (reportHash !== m.report) return "report-mismatch";
  if (m.mutateSample !== mutateSample) return "sample-changed";
  const files = (Array.isArray(changed) ? changed : []).filter((f) => isPlain(f) && typeof f.path === "string");
  const entries = registry ?? hookRegistry();
  const config = (path) => {
    const entry = entryOf(path, entries);
    const rel = entry ? path.slice(entry.dir.length + 1) : path;
    return rel === "package.json" || rel === "package-lock.json" || RESET_CONFIG.test(path.slice(path.lastIndexOf("/") + 1));
  };
  if (files.some((f) => config(f.path))) return "config-changed";
  if (files.some((f) => f.class === "test" && f.status === "deleted")) return "test-deleted";
  if (!Object.hasOwn(m, "strykerVersion") || m.strykerVersion !== installedVersion) return "stryker-version";
  // A report of capped lines (one mutant each) is no history for a run of every
  // mutant, and the other way round. The mark says `off` only for an uncapped run.
  if ((m.perLine === "off" ? "off" : "on") !== perLine) return "line-cap-changed";
  return null;
}

// AC-2: the version of the Stryker core installed in a package (`X.Y.Z`, with an
// optional `-pre` suffix, exactly as written), or null: absent, unreadable or
// not a version.
export function strykerVersion(root, pkg) {
  try {
    const v = JSON.parse(readFileSync(join(root, pkg, "node_modules", "@stryker-mutator", "core", "package.json"), "utf8"))?.version;
    return typeof v === "string" && /^\d+\.\d+\.\d+(-.+)?$/.test(v) ? v : null;
  } catch {
    return null;
  }
}

// AC-5, AC-6, R-5: where the time of one package went in this run. `reports`
// are the Stryker reports this run produced (one per call or slice), `logs` the
// output text of each Stryker call. Only mutants that ran (Killed, Survived,
// Timeout) count; null when one of them has no valid `duration` (a report of an
// older Stryker). `slowest` holds only path, line, mutator name and ms.
const TIMED = new Set(["Killed", "Survived", "Timeout"]);
const DRY_RUN = /Initial test run succeeded\b.*\(net (\d+) ms, overhead (\d+) ms\)/;
export function mutationTiming({ reports, logs }) {
  let dryRunMs = 0;
  for (const text of Array.isArray(logs) ? logs : []) {
    for (const line of String(text ?? "").split("\n")) {
      const m = DRY_RUN.exec(line);
      if (m) dryRunMs += Number(m[1]) + Number(m[2]);
    }
  }
  const ran = [];
  for (const report of Array.isArray(reports) ? reports : []) {
    for (const [path, data] of Object.entries(isPlain(report?.files) ? report.files : {})) {
      for (const m of Array.isArray(data?.mutants) ? data.mutants : []) {
        if (!TIMED.has(m?.status)) continue;
        if (typeof m.duration !== "number" || !Number.isFinite(m.duration) || m.duration < 0) return null;
        const line = m.location?.start?.line;
        ran.push({ path, line: Number.isInteger(line) ? line : 0, mutator: typeof m.mutatorName === "string" ? m.mutatorName : "?", ms: Math.round(m.duration) });
      }
    }
  }
  const slowest = [...ran]
    .sort((a, b) => b.ms - a.ms || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) || a.line - b.line)
    .slice(0, 5)
    .map((r) => `${r.path}:${r.line} ${r.mutator} ${r.ms}`);
  return { dryRunMs, mutantsMs: ran.reduce((n, r) => n + r.ms, 0), mutants: ran.length, slowest };
}

// What each Stryker call of this process produced, per package, for `timing`.
const timingData = new Map();
// Error codes of the progress writes that failed in this process (AC-11), one note each.
const progressWriteFailures = new Set();
// Line cap (stryker-line-cap.mjs): what the cap of each first-pass Stryker call of this process counted,
// per package and per mutated ranges — a run repeated over the same ranges counts once, chunks add up.
const lineCapCounts = new Map();
function readLineCapCount(file) {
  try {
    const c = JSON.parse(readFileSync(file, "utf8"));
    return isPlain(c) && isCount(c.candidates) && isCount(c.kept) ? { candidates: c.candidates, kept: c.kept } : null;
  } catch {
    return null;
  }
}
// The `lineCap` field of the output: the mode, and per package what the cap kept (null: Stryker left no count).
function lineCapField(mode) {
  const packages = {};
  for (const [pkg, runs] of mode === "on" ? lineCapCounts : []) {
    const counts = [...runs.values()].filter(Boolean);
    packages[pkg] = counts.length
      ? { candidates: counts.reduce((n, c) => n + c.candidates, 0), kept: counts.reduce((n, c) => n + c.kept, 0) }
      : null;
  }
  return { mode, packages };
}
function progressNotes(notes) {
  for (const code of progressWriteFailures) {
    const note = `progress write failed: ${code}`;
    if (!notes.includes(note)) notes.push(note);
  }
}
const timingOf = (pkg) => {
  if (!timingData.has(pkg)) timingData.set(pkg, { reports: [], logs: [] });
  return timingData.get(pkg);
};

// A `file:line` entry → { file, n }.
const splitLine = (l) => ({ file: l.slice(0, l.lastIndexOf(":")), n: Number(l.slice(l.lastIndexOf(":") + 1)) });
const byFileLine = (x, y) => {
  const [a, b] = [splitLine(x), splitLine(y)];
  return a.file < b.file ? -1 : a.file > b.file ? 1 : a.n - b.n;
};
// `file:line` entries → ranges, in file and line order, neighbours merged.
const toSortedRanges = (lines) => linesToRanges([...new Set(lines)].sort(byFileLine));
// A file the base diff does not list did not change: no hunk, lines in place.
const headersOf = (headers, file) => (isPlain(headers) && Object.hasOwn(headers, file) ? headers[file] : []);

// How many lines added at one edge of a touched span go to its `keep` (gate
// round 2). A node an edge insertion builds around a dead span — a guard line,
// an appended operand — is a few lines; a big inserted block is new code like
// any other, drawn by the sample (what is not drawn goes to `leftOut`). Lines
// past the cap stay in `remutate`, with no history.
const EDGE_KEEP_MAX = 8;

// What the change did to the base-tree span s–e of one file: `images` (each
// line's place now, null = removed or rewritten), whether it is `touched`, and
// the current lines `lo`–`hi` that hold what it became.
// A span is touched when a line of it was removed or rewritten, or a line was
// inserted inside it — and (fix of gate round 1) when lines were added right
// at its edge: `x &&` put above `a &&\n!b` makes `(x && a) && !b`, and the old
// `a && !b` node is gone. At an edge:
// - a pure insertion (the neighbouring base line is kept) touches any span;
// - a rewritten neighbour touches a span over several lines (`if (` rewritten
//   to `if (x &&` above a two-line condition). A rewritten line next to a
//   one-line span leaves it carried: AC-7.c carries the mutants of lines 19
//   and 21 when line 20 is rewritten.
// A touched span's `lo`–`hi` (its `keep`, never drawn out by a sample) reaches
// over up to EDGE_KEEP_MAX added lines at each edge, so Stryker, which only
// mutates a node wholly inside one `--mutate` range, can build a new node that
// reaches the insertion through a dead span. It covers only those: a new node
// that STARTS on a carried line (a `.filter()` put in the middle of a chain
// whose earlier lines hold no dead span) is mutated only by a full run of the
// window — accepted risk. Null `lo`/`hi`: nothing of the span is left.
function spanFate(headers, s, e) {
  const images = [];
  for (let n = s; n <= e; n++) images.push(mapOldLine(headers, n));
  const shown = images.filter((x) => x !== null);
  if (!shown.length) return { images, touched: true, lo: null, hi: null };
  const inside = images.some((x, i) => x === null || (i > 0 && x !== images[i - 1] + 1));
  // The current lines with no base-tree line right before what is left of the
  // span and right after it — lines inserted or rewritten at its edges — up to
  // EDGE_KEEP_MAX on each side.
  let lo = shown[0];
  while (lo > 1 && shown[0] - lo < EDGE_KEEP_MAX && mapNewLine(headers, lo - 1) === null) lo--;
  let hi = shown.at(-1);
  while (hi - shown.at(-1) < EDGE_KEEP_MAX && mapNewLine(headers, hi + 1) === null) hi++;
  const insertedBefore = lo < shown[0] && (s === 1 || mapOldLine(headers, s - 1) !== null);
  const insertedAfter = hi > shown.at(-1) && mapOldLine(headers, e + 1) !== null;
  const multiLineEdge = e > s && (lo < shown[0] || hi > shown.at(-1));
  const touched = inside || insertedBefore || insertedAfter || multiLineEdge;
  return touched ? { images, touched, lo, hi } : { images, touched, lo: shown[0], hi: shown.at(-1) };
}

// What the history says of each window line: "mutated", "leftOut" or null
// (no history — new or changed since the base tree). The window side is
// walked (mapNewLine); the history's ranges are never expanded.
function lineHistory(windowLines, history, headers) {
  const mutated = rangeIntervals(history?.mutated ?? []) ?? new Map();
  const leftOut = rangeIntervals(history?.leftOut ?? []) ?? new Map();
  const out = new Map();
  for (const l of windowLines) {
    const { file, n } = splitLine(l);
    const old = mapNewLine(headersOf(headers, file), n);
    out.set(l, old === null ? null : covers(mutated.get(file), old) ? "mutated" : covers(leftOut.get(file), old) ? "leftOut" : null);
  }
  return out;
}

// AC-4: what one package remutates and what it carries. `window` are the
// window's ranges, `history` the mark's `{ mutated, leftOut }` (base-tree
// numbering; null = reset package), `survivors` the ranges of every not-dead
// mutant of the previous report and every NoTest of the record (a bare file:
// a survivor without a line), `killed` the ranges of its dead mutants,
// `headers` `{ file: hunk headers }` from the base tree, `risky` the files with
// a risk axis now. `carried` counts the images of `mutated` left unremutated.
// `keep` is the part of `remutate` no draw may leave out (R-3): the lines of
// every previous survivor and the whole span of every touched dead mutant —
// from its first image to its last, the lines inserted inside or at its edges
// included (spanFate) — so Stryker can rebuild the mutant and give it a new
// verdict. Only the rest is drawn.
export function incrementalWindow({ window, history, survivors, killed, headers, risky }) {
  const win = [...new Set(rangeLines(Array.isArray(window) ? window : []))].sort(byFileLine);
  if (!history) return { remutate: toSortedRanges(win), leftOut: [], carried: 0, keep: [] };
  const inWindow = new Set(win);
  const risk = new Set(Array.isArray(risky) ? risky : []);
  const known = lineHistory(win, history, headers);
  const remutate = new Set();
  const keep = new Set();
  for (const l of win) {
    const h = known.get(l);
    if (h === null || (h === "leftOut" && risk.has(splitLine(l).file))) remutate.add(l);
  }
  // The images go to `remutate`; the window lines `lo`–`hi` go to `keep`. A
  // line there that is no image of the span is a line inserted inside it or at
  // its edge — no history (mapOldLine keeps order) — so it is in `remutate`
  // already, and `keep` never reaches past `remutate`.
  const addSpan = (file, fate) => {
    for (const img of fate.images) if (img !== null && inWindow.has(`${file}:${img}`)) remutate.add(`${file}:${img}`);
    if (fate.lo === null) return;
    for (const l of win) {
      const { file: f, n } = splitLine(l);
      if (f === file && n >= fate.lo && n <= fate.hi) keep.add(l);
    }
  };
  for (const s of Array.isArray(survivors) ? survivors : []) {
    const m = RANGE.exec(String(s));
    if (m) addSpan(m[1], spanFate(headersOf(headers, m[1]), Number(m[2]), Number(m[3])));
    else
      for (const l of win)
        if (splitLine(l).file === String(s)) {
          remutate.add(l);
          keep.add(l);
        }
  }
  // A touched dead mutant (spanFate) has its whole span remutated, never carried.
  for (const k of Array.isArray(killed) ? killed : []) {
    const m = RANGE.exec(String(k));
    if (!m) continue;
    const fate = spanFate(headersOf(headers, m[1]), Number(m[2]), Number(m[3]));
    if (fate.touched) addSpan(m[1], fate);
  }
  const left = win.filter((l) => known.get(l) === "leftOut" && !remutate.has(l));
  const carried = win.filter((l) => known.get(l) === "mutated" && !remutate.has(l)).length;
  return {
    remutate: toSortedRanges([...remutate]),
    leftOut: toSortedRanges(left),
    carried,
    keep: toSortedRanges([...keep].filter((l) => remutate.has(l))),
  };
}

// The tests of a report's `testFiles` by id, as `file › name` (killSets's key).
const TEST_KEY_SEP = " › ";
function testKeysById(testFiles) {
  const out = new Map();
  for (const [file, data] of Object.entries(isPlain(testFiles) ? testFiles : {})) {
    for (const t of Array.isArray(data?.tests) ? data.tests : []) {
      if (isPlain(t) && t.id !== undefined && t.id !== null && typeof t.name === "string") out.set(String(t.id), `${file}${TEST_KEY_SEP}${t.name}`);
    }
  }
  return out;
}

// A function that rewrites a mutant's killedBy/coveredBy from the ids of `from`
// (another run's testFiles) to the ids of `into`. With `all`, every test of
// `from` is listed in `into` (mutated) at once; otherwise a test `into` lacks
// is added, under its file with a fresh id, when a mutant first names it. An
// id `from` does not list stays unresolvable (`?<id>`), never another test's id.
function testIdMapper(into, from, { all = false } = {}) {
  const idOf = new Map();
  const used = new Set();
  for (const [id, key] of testKeysById(into)) {
    idOf.set(key, id);
    used.add(id);
  }
  const fromKeys = testKeysById(from);
  let n = 0;
  const fresh = () => {
    while (used.has(String(n))) n++;
    used.add(String(n));
    return String(n);
  };
  const local = new Map();
  const mapped = (id) => {
    if (local.has(id)) return local.get(id);
    const key = fromKeys.get(id);
    if (key === undefined) return `?${id}`;
    let to = idOf.get(key);
    if (to === undefined) {
      to = fresh();
      idOf.set(key, to);
      const file = key.slice(0, key.indexOf(TEST_KEY_SEP));
      const t = (from[file]?.tests ?? []).find((x) => isPlain(x) && String(x.id) === id);
      if (!isPlain(into[file])) {
        const { tests: _tests, ...meta } = isPlain(from[file]) ? from[file] : {};
        into[file] = { ...structuredClone(meta), tests: [] };
      }
      if (!Array.isArray(into[file].tests)) into[file].tests = [];
      into[file].tests.push({ ...structuredClone(t), id: to });
    }
    local.set(id, to);
    return to;
  };
  if (all) for (const id of fromKeys.keys()) mapped(id);
  const remap = (ids) => (Array.isArray(ids) ? [...new Set(ids.map((x) => mapped(String(x))))] : ids);
  return (m) => {
    if (!isPlain(m)) return m;
    if (m.killedBy !== undefined) m.killedBy = remap(m.killedBy);
    if (m.coveredBy !== undefined) m.coveredBy = remap(m.coveredBy);
    return m;
  };
}

// fix stryker-split-chunks AC-5 / test-redundancy-reduce AC-27: one report
// from the clean chunks' reports — the union of their `files`, every other
// field from the first. Each chunk numbers its test ids from "0": every test
// (file › name) gets one merged id, listed once under its file, and each
// chunk's mutants go through that chunk's own id map. No report: null.
export function mergeChunkReports(reports) {
  const clean = (Array.isArray(reports) ? reports : []).filter(isPlain);
  if (!clean.length) return null;
  const testFiles = {};
  const files = {};
  for (const r of clean) {
    const carry = testIdMapper(testFiles, isPlain(r.testFiles) ? r.testFiles : {}, { all: true });
    for (const [file, data] of Object.entries(isPlain(r.files) ? r.files : {})) {
      const copy = structuredClone(data);
      if (Array.isArray(copy?.mutants)) copy.mutants = copy.mutants.map(carry);
      files[file] = copy;
    }
  }
  return clean.some((r) => isPlain(r.testFiles)) ? { ...clean[0], files, testFiles } : { ...clean[0], files };
}

// AC-5: the package's report after an incremental run — every dead, untouched
// mutant of `previous` moved to the current tree (lines by mapOldLine, columns
// as they were) whose whole span falls in the window, plus every mutant of
// `current` (phantom retry already merged). A carried mutant with the identity
// of a new one (mergePhantomRetry's key) gives way to it. `pkgDir` relativizes
// absolute report keys.
export function mergeCarriedReport({ previous, current, headers, window, pkgDir = null }) {
  const merged = isPlain(current) ? structuredClone(current) : {};
  const files = isPlain(merged.files) ? merged.files : {};
  // Stryker numbers test ids per run ("0", "1", …): a carried mutant's
  // killedBy/coveredBy name the previous run's tests. Both reports with tests:
  // each id goes to the current id of the same test (file › name), a test only
  // the previous run had is added with an id of its own (test-redundancy-reduce
  // AC-27).
  const carryIds =
    isPlain(previous?.testFiles) && isPlain(merged.testFiles) ? testIdMapper(merged.testFiles, previous.testFiles) : (m) => m;
  const keyOf = new Map(); // rel → key of `files`
  const fresh = new Set();
  for (const [file, data] of Object.entries(files)) {
    const rel = relFile(file, pkgDir);
    keyOf.set(rel, file);
    for (const m of data?.mutants ?? []) fresh.add(mutantKey(rel, m));
  }
  const inWindow = new Set(rangeLines(Array.isArray(window) ? window : []));
  for (const [file, data] of Object.entries(isPlain(previous?.files) ? previous.files : {})) {
    const rel = relFile(file, pkgDir);
    for (const m of data?.mutants ?? []) {
      if (!KILLED.has(m?.status)) continue;
      const s = m.location?.start?.line;
      const e = m.location?.end?.line;
      if (!Number.isInteger(s) || !Number.isInteger(e) || e < s) continue;
      // A touched one (spanFate: inside or at its edges) is remutated instead.
      const { images, touched } = spanFate(headersOf(headers, rel), s, e);
      if (touched || images.some((x) => !inWindow.has(`${rel}:${x}`))) continue;
      const moved = carryIds(structuredClone(m));
      moved.location.start.line = images[0];
      moved.location.end.line = images.at(-1);
      if (fresh.has(mutantKey(rel, moved))) continue;
      if (!keyOf.has(rel)) {
        const { mutants: _old, ...meta } = data;
        keyOf.set(rel, rel);
        files[rel] = { ...structuredClone(meta), mutants: [] };
      }
      const into = files[keyOf.get(rel)];
      if (!Array.isArray(into.mutants)) into.mutants = [];
      into.mutants.push(moved);
    }
  }
  return { ...(isPlain(previous) ? previous : {}), ...merged, files };
}

// AC-6: the `sampling` entry of one package once its report is merged —
// `population` the window's lines outside a risk axis, `leftOut` how many of
// them no run mutated, `mutants`/`killed` the merged report's non-phantom
// mutants in files with no risk axis, `alive` the package's warnings. Null
// when nothing was left out, there is no mutant, or nothing was sampled.
export function carriedSampling({ pkg, population, leftOut, mutants, killed, alive }) {
  if (![population, leftOut, mutants, killed, alive].every(isCount)) return null;
  if (leftOut === 0 || mutants === 0 || leftOut >= population) return null;
  const sampled = population - leftOut;
  return {
    pkg,
    population,
    sampled,
    mutants,
    killed,
    score: sampleScore(killed, mutants),
    margin: sampleMargin(killed, mutants),
    estimated: Math.round((alive * population) / sampled),
  };
}

// The `incremental`/`fullRun` field of a gate-mutate output, validated once
// for every reader (FACTS, page): `{ mode: "incremental", baseTree, remutated,
// carried, reset }`, `{ mode: "full", reason }`, or null for no field, both
// fields, or a malformed one (AC-11, AC-12). Never throws.
export function carryMode(json) {
  if (!isPlain(json)) return null;
  const inc = json.incremental;
  const full = json.fullRun;
  if (inc !== undefined && full !== undefined) return null;
  if (inc !== undefined) {
    if (!isPlain(inc) || typeof inc.baseTree !== "string" || !isCount(inc.remutated) || !isCount(inc.carried)) return null;
    if (inc.reset !== undefined && !(isPlain(inc.reset) && Object.values(inc.reset).every((v) => typeof v === "string"))) return null;
    return { mode: "incremental", baseTree: inc.baseTree, remutated: inc.remutated, carried: inc.carried, reset: inc.reset ?? {} };
  }
  if (full !== undefined) return isPlain(full) && typeof full.reason === "string" ? { mode: "full", reason: full.reason } : null;
  return null;
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}
function writeBeside(root, pkg, rel, value) {
  mkdirSync(join(root, pkg, "reports", "mutation"), { recursive: true });
  writeFileSync(join(root, pkg, rel), JSON.stringify(value, null, 2) + "\n");
}

// Every target's pre-run text, on disk while Stryker mutates in place — so a
// run killed mid-mutant can be undone by the NEXT gate-mutate, not only by a
// process that is already gone (fix gate-deferred). test-dedupe.mjs backs up
// its own in-place targets here too, so the same restore applies to them.
export const BACKUP = join(".stryker-tmp", "gate-backup.json");
// Who is running Stryker in a package right now: `{ pid, pidStart }`, the
// identity the heavy queue keeps for its entries. It tells a run that is still
// alive from one that died (AC-59.k): a live run's backup is never restored.
// test-dedupe.mjs takes the same mark (markRun/unmarkRun/liveRuns/
// restoreDeadRuns), so its Stryker and the gate's never share a package.
const RUN_MARK = join(".stryker-tmp", "gate-run.json");
// The package's mutex (heavy-slot.mjs's withLockSync) around every judgement
// of its mark that may write or remove it: taking it, and removing a dead
// one. Without it two runs racing over one dead mark could each judge it dead
// and the second remove the mark the first had just written.
const RUN_LOCK = join(".stryker-tmp", "gate-run.lock");
const LIVE_RUN = "a gate-mutate run is live in this worktree";
// Throws when another live run holds the package: two runs that both passed
// the check at start (one was still waiting for its slot) never overlap. The
// judgement and the write are one step under the package's mutex, and the
// mark is written to a temporary file and renamed: nobody reads it half
// written (an unreadable mark counts as dead). The refusal carries `liveRun`,
// so a caller tells it from any other failure.
export function markRun(root, pkg) {
  const file = join(root, pkg, RUN_MARK);
  mkdirSync(join(root, pkg, ".stryker-tmp"), { recursive: true });
  withLockSync(join(root, pkg, RUN_LOCK), () => {
    const other = existsSync(file) ? judgeMark(file) : null;
    if (other) throw Object.assign(new Error(`${LIVE_RUN} — ${pkg} (pid ${other.pid}): wait for it to finish; nothing was mutated`), { liveRun: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ pid: process.pid, pidStart: pidStartOf(process.pid) }));
    renameSync(tmp, file);
  });
}
// Only the run that wrote a mark removes it.
export function unmarkRun(root, pkg) {
  const file = join(root, pkg, RUN_MARK);
  if (readJson(file)?.pid === process.pid) rmSync(file, { force: true });
}
// The packages another live gate-mutate is working in. A mark whose process
// is gone is removed; this process's own mark never counts.
export function liveRuns(root, registry) {
  const live = [];
  for (const { id: pkg } of registry) {
    const file = join(root, pkg, RUN_MARK);
    if (!existsSync(file)) continue;
    const mark = withLockSync(join(root, pkg, RUN_LOCK), () => judgeMark(file));
    if (mark) live.push({ pkg, pid: mark.pid });
  }
  return live;
}
// With the package's mutex held: the mark of another live process, else null
// — a dead mark, an unreadable one or this process's own is removed.
function judgeMark(file) {
  const mark = readJson(file);
  if (mark && Number.isInteger(mark.pid) && mark.pid !== process.pid && pidAlive(mark.pid, mark.pidStart)) return mark;
  rmSync(file, { force: true });
  return null;
}
// gate-mutate-reuse-speedup AC-12: the base a run found, kept beside it while the run
// works (`mutation.pre-run.json`, `gate-carry.pre-run.json`, in reports/mutation/) and
// given back when the run dies. Every step is best effort: a copy that is missing or
// unreadable is put back as it is (or dropped), never thrown — the reset reasons of
// the mark (`no-mark`, `mark-corrupt`, `report-mismatch`) decide what the next run does.
const BASE_FILES = [
  [REPORT, "reports/mutation/mutation.pre-run.json"],
  [CARRY_FILE, "reports/mutation/gate-carry.pre-run.json"],
];
function tryStep(fn) {
  try {
    fn();
  } catch {
    /* best effort */
  }
}
// Copies the report and the mark of each package, dropping any copy left before.
function keepBase(root, pkgs) {
  for (const pkg of pkgs) {
    for (const [live, copy] of BASE_FILES) {
      tryStep(() => rmSync(join(root, pkg, copy), { force: true }));
      if (existsSync(join(root, pkg, live))) tryStep(() => copyFileSync(join(root, pkg, live), join(root, pkg, copy)));
    }
  }
}
// Exit 0 or 1: the copies go.
function dropBase(root, pkgs) {
  for (const pkg of pkgs) for (const [, copy] of BASE_FILES) tryStep(() => rmSync(join(root, pkg, copy), { force: true }));
}
// A death: every package that left a copy gets its bytes back (a file with no copy is
// removed — the base had none), and the copies go.
function giveBackBase(root, pkgs) {
  for (const pkg of pkgs) {
    if (!BASE_FILES.some(([, copy]) => existsSync(join(root, pkg, copy)))) continue;
    for (const [live, copy] of BASE_FILES) {
      const from = join(root, pkg, copy);
      if (existsSync(from)) tryStep(() => renameSync(from, join(root, pkg, live)));
      else tryStep(() => rmSync(join(root, pkg, live), { force: true }));
    }
  }
}
// Stryker mutates code; a stylesheet or JSON under src/ has nothing to mutate.
// Placeholder base of a plan made without a repo; gate-mutate always passes the real gitlink.
const GITLINK_UNSET = "0000000";
const MUTABLE = /\.[cm]?[jt]sx?$/;
// RuntimeError is NOT killed (fix heavy-step-queue AC-30): Stryker reports a
// test runner that crashed three times — heap cap, MemoryMax, OOM — as
// RuntimeError, and that proves nothing about the mutant. A Timeout cannot be
// told apart from a legitimate infinite loop, so it stays killed.
const KILLED = new Set(["Killed", "Timeout", "CompileError"]);
export const RUNTIME_ERROR_REASON = "worker killed by memory/runtime error";
const TEST_FILE = /\.(spec|test)\.[cm]?[jt]sx?$/;
const CODE_EXT = /\.[cm]?[jt]sx?$/;

// [dir/, name] of a repo path.
const splitPath = (p) => {
  const i = p.lastIndexOf("/");
  return [p.slice(0, i + 1), p.slice(i + 1)];
};

// What to mutate, per package, as Stryker `--mutate` line ranges relative to
// the package. Nothing a fix touched may vanish silently: every changed file
// that Stryker cannot prove goes to `notMutated` with the reason, and still
// needs the manual reversal proof. Docs need none. A package is a registry
// entry (`registry`, default: this hook's own repo); source of a package with
// no stryker.config.mjs is `no-stryker`.
// An app whose `*.spec.*` files are not tests (packages.mjs > specFilesAreTests
// false): its non-code files under src/ read `not-source` and its test files
// get no `test-only` note (mobile-expo-foundation AC-7).
const strictApp = (entry) => entry.kind === "app" && entry.specFilesAreTests === false;

export function planMutation(files, registry = hookRegistry(), { gitlink = GITLINK_UNSET } = {}) {
  const packages = {};
  const notMutated = [];
  const skip = (path, reason) => notMutated.push({ path, reason });
  const planned = []; // [dir/, base] of every mutated source file
  const goIds = new Set();
  for (const f of files) {
    if (f.class === "docs" || f.class === "test") continue;
    const entry = entryOf(f.path, registry);
    if (f.class !== "src") {
      skip(f.path, entry ? "not-source" : "outside-packages");
      continue;
    }
    if (f.status === "deleted") {
      skip(f.path, "deleted");
      continue;
    }
    // Source of a packages/<x> the registry does not hold (no package.json).
    if (!entry) {
      skip(f.path, "outside-packages");
      continue;
    }
    const isGo = entry.runner === "go";
    if (isGo ? !f.path.endsWith(".go") : !MUTABLE.test(f.path) || f.path.endsWith(".d.ts")) {
      skip(f.path, strictApp(entry) ? "not-source" : "non-code");
      continue;
    }
    if (f.ranges.length === 0) {
      skip(f.path, "deletion-only");
      continue;
    }
    if (!isGo && !entry.stryker) {
      skip(f.path, "no-stryker");
      continue;
    }
    const rel = f.path.slice(entry.dir.length + 1);
    (packages[entry.id] ||= []).push(...f.ranges.map(([a, b]) => `${rel}:${a}-${b}`));
    if (isGo) goIds.add(entry.id);
    const [dir, name] = splitPath(f.path);
    planned.push([dir, name.replace(isGo ? /\.go$/ : CODE_EXT, "")]);
  }
  // A test is proven by a mutation run only when the source it guards was
  // mutated: `x.controller.spec.ts` guards `x.controller.ts`, never its
  // `x.service.ts` sibling — the same prefix rule guardingTests() uses.
  // A Go test file is `x_test.go` next to `x.go`.
  for (const f of files) {
    if (f.class !== "test" || f.status === "deleted") continue;
    const [dir, name] = splitPath(f.path);
    const guards = (b) => name.startsWith(`${b}.`) || (name.endsWith("_test.go") && name.startsWith(`${b}_test.`));
    // An app with dedicated `*.test.*` files (mobile) keeps no note for a test
    // whose source was not mutated: the test is simply outside the mutation.
    const entry = entryOf(f.path, registry);
    if (!planned.some(([d, b]) => d === dir && guards(b)) && !(entry && strictApp(entry))) skip(f.path, "test-only");
  }
  // R-1: the Go mutation runs through go-run.mjs, a node command.
  const commands = Object.fromEntries([...goIds].map((id) => [id, `${gcli("go-run")} mutate ${gitlink}`]));
  return goIds.size ? { packages, notMutated, commands } : { packages, notMutated };
}

/**
 * unaccountedSources(files, { stryker, mutated, notMutated, dirOf }) → paths
 * Fix go-full-run-coverage (A): the changed sources (class `src`) of `files`
 * that are neither mutated — a file of Stryker's plan (`stryker`: package id →
 * `rel:a-b` ranges, `dirOf(id)` its directory) or a key of `mutated` (gremlins
 * verdicts) — nor in `notMutated` (a `<path>:<line>` not-run entry counts for
 * its file). Empty when every changed source is accounted for.
 */
export function unaccountedSources(files, { stryker = {}, mutated = {}, notMutated = [], dirOf = (id) => id } = {}) {
  const accounted = new Set(Object.keys(mutated));
  for (const n of notMutated) {
    accounted.add(n.path);
    accounted.add(n.path.replace(/:\d+$/, ""));
  }
  for (const [id, ranges] of Object.entries(stryker)) for (const r of ranges ?? []) accounted.add(`${dirOf(id)}/${r.slice(0, r.lastIndexOf(":"))}`);
  return files.filter((f) => f.class === "src" && !accounted.has(f.path)).map((f) => f.path);
}

// The tests that guard a fix in one package, package-relative: the test files
// the fix diff added or changed (where the regression test for each CONFIRMED
// finding lives) plus the specs next to each mutated file (x.ts → x.spec.ts,
// x.guard.spec.ts, x.test.tsx). Running every "related" test instead is both
// slow (one widely imported service pulls in hundreds of suites) and brittle
// (any flaky suite fails Stryker's initial run).
// A test that reads source as text (AC-17) is left out here, where the list
// is made: see readsSourceAsText. excludedTests() names what was left out.
export function guardingTests(root, pkg, files, ranges) {
  return candidateTests(root, pkg, files, ranges).filter((t) => !readsSourceAsText(testText(root, pkg, t)));
}

export function excludedTests(root, pkg, files, ranges) {
  return candidateTests(root, pkg, files, ranges)
    .filter((t) => readsSourceAsText(testText(root, pkg, t)))
    .map((t) => ({ path: `${pkg}/${t}`, reason: "source-text" }));
}

function testText(root, pkg, rel) {
  const abs = join(root, pkg, rel);
  return existsSync(abs) ? readFileSync(abs, "utf8") : "";
}

function candidateTests(root, pkg, files, ranges) {
  const tests = new Set(changedTests(pkg, files));
  const mutated = new Set(ranges.map((r) => r.slice(0, r.lastIndexOf(":"))));
  for (const rel of mutated) for (const t of siblingTests(root, pkg, rel)) tests.add(t);
  return [...tests].sort();
}

// The test files of one package the diff added or changed, package-relative.
function changedTests(pkg, files) {
  const out = [];
  for (const f of files) {
    if (f.status === "deleted" || f.class !== "test" || !f.path.startsWith(`${pkg}/`)) continue;
    if (TEST_FILE.test(f.path)) out.push(f.path.slice(pkg.length + 1));
  }
  return out;
}

// The specs next to one mutated file on disk (x.ts → x.spec.ts,
// x.guard.spec.ts, x.test.tsx), package-relative. A deleted one is not on
// disk, so it is never listed.
function siblingTests(root, pkg, rel) {
  const slash = rel.lastIndexOf("/");
  const dir = slash === -1 ? "" : rel.slice(0, slash);
  const base = rel.slice(slash + 1).replace(CODE_EXT, "");
  const abs = join(root, pkg, dir);
  if (!existsSync(abs)) return [];
  return readdirSync(abs)
    .filter((name) => name.startsWith(`${base}.`) && TEST_FILE.test(name))
    .map((name) => (dir ? `${dir}/${name}` : name));
}

// fix stryker-split-chunks AC-3: the module specifiers one file names with a
// string literal — `import … from`, `export … from` (`import type` too),
// `import '…'`, `import('…')`, `require('…')`, `jest.mock('…')`, `vi.mock('…')`.
const SPECIFIER_FORMS = [
  /\bfrom\s*(['"])([^'"\n]+)\1/g,
  /\bimport\s*(['"])([^'"\n]+)\1/g,
  /(?:\bimport|\brequire|\bjest\.mock|\bvi\.mock)\s*\(\s*(['"`])([^'"`\n$]+)\1\s*[,)]/g,
];
export function importSpecifiers(text) {
  const out = new Set();
  for (const form of SPECIFIER_FORMS) for (const m of String(text ?? "").matchAll(form)) out.add(m[2]);
  return [...out];
}

// Where a relative specifier of the package-relative file `fromRel` lands, as
// a package-relative path — the exact path, then `.js` read as `.ts`/`.tsx`,
// then each extension, then `<dir>/index.*` — or null: not relative, leaving
// the package, or no such file.
const RESOLVE_EXT = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"];
export function resolveRelative(pkgDir, fromRel, spec) {
  const isRelative = spec === "." || spec === ".." || spec.startsWith("./") || spec.startsWith("../");
  if (!isRelative) return null;
  const target = posix.normalize(posix.join(posix.dirname(fromRel), spec));
  if (target === ".." || target.startsWith("../") || posix.isAbsolute(target)) return null;
  const candidates = [target];
  if (target.endsWith(".js")) candidates.push(`${target.slice(0, -3)}.ts`, `${target.slice(0, -3)}.tsx`);
  candidates.push(...RESOLVE_EXT.map((e) => `${target}${e}`), ...RESOLVE_EXT.map((e) => posix.join(target, `index${e}`)));
  return (
    candidates.find((rel) => {
      try {
        return statSync(join(pkgDir, rel)).isFile();
      } catch {
        return false;
      }
    }) ?? null
  );
}

// fix stryker-split-chunks AC-3: the tests of each mutated file of `ranges`
// — its sibling specs plus every test of the diff that reaches it through
// relative imports inside the package, directly or transitively (a cycle is
// walked once). A test that reads source as text is left out (excludedTests).
// `{ file: [test, …] }`, package-relative, each list sorted.
export function testsByFile(root, pkg, files, ranges) {
  const pkgDir = join(root, pkg);
  const mutated = [...new Set((ranges ?? []).map(rangeFile))];
  const out = Object.fromEntries(mutated.map((f) => [f, new Set(siblingTests(root, pkg, f))]));
  const specifiers = new Map();
  const specifiersOf = (rel) => {
    if (!specifiers.has(rel)) specifiers.set(rel, CODE_EXT.test(rel) ? importSpecifiers(testText(root, pkg, rel)) : []);
    return specifiers.get(rel);
  };
  for (const test of changedTests(pkg, files ?? [])) {
    const seen = new Set([test]);
    const stack = [test];
    while (stack.length) {
      const cur = stack.pop();
      for (const spec of specifiersOf(cur)) {
        const next = resolveRelative(pkgDir, cur, spec);
        if (next !== null && !seen.has(next)) {
          seen.add(next);
          stack.push(next);
        }
      }
    }
    for (const f of mutated) if (f !== test && seen.has(f)) out[f].add(test);
  }
  const reads = new Map();
  const readsText = (t) => {
    if (!reads.has(t)) reads.set(t, readsSourceAsText(testText(root, pkg, t)));
    return reads.get(t);
  };
  return Object.fromEntries(Object.entries(out).map(([f, set]) => [f, [...set].filter((t) => !readsText(t)).sort()]));
}

// fix stryker-split-chunks AC-1: a Stryker run died of memory — it failed
// (exit code ≠ 0 or a signal) and its stdout or stderr says `ran out of
// memory`, in any case. Any other failure is not one.
const OUT_OF_MEMORY = /ran out of memory/i;
export function isOutOfMemory({ status, signal, stdout, stderr } = {}) {
  const failed = Boolean(signal) || status !== 0;
  return failed && (OUT_OF_MEMORY.test(String(stdout ?? "")) || OUT_OF_MEMORY.test(String(stderr ?? "")));
}

// Paths ordered by code point (not by UTF-16 unit, as Array#sort does).
const byCodePoint = (x, y) => {
  const a = [...x];
  const b = [...y];
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const d = a[i].codePointAt(0) - b[i].codePointAt(0);
    if (d !== 0) return d;
  }
  return a.length - b.length;
};

// fix stryker-split-chunks AC-2: the two halves of a group of mutated files,
// in code-point order, the first with ⌈n/2⌉ of them.
export function splitInHalves(files) {
  const sorted = [...files].sort(byCodePoint);
  const cut = Math.ceil(sorted.length / 2);
  return [sorted.slice(0, cut), sorted.slice(cut)];
}

// gate-convergence-v2 AC-17: a test that reads a source file as TEXT
// (readFileSync/readSource/openSync) fails Stryker's in-place instrumentation
// on the dry run, so it can never guard a mutation run. Real guards rarely
// pass a literal path: they build it with join(...), take it as a helper's
// parameter (`read('send.service.ts')`) or walk a directory for `.ts` files
// (preflight finding). So the file is judged as a whole: a read call plus any
// source-path string literal that is not a module specifier (ESM imports end
// in `.js`). SQL under prisma/migrations is not source. Erring wide only
// leaves a file's mutants to fewer tests (survivors still show); erring narrow
// kills the round with exit 2.
const READ_CALL = /\b(?:readFileSync|readSource|openSync)\s*\(/;
const SPECIFIER =
  /(?:\bfrom\s*|\b(?:import|require|requireActual|mock|doMock|unstable_mockModule)\s*\(\s*)(['"`])[^'"`\n]*\1/g;
const LITERAL = /(['"`])((?:(?!\1)[^\\\n]|\\.)*)\1/g;
const isSourcePath = (p) => p === "src" || /(^|\/)src\//.test(p) || /\.(ts|tsx|js)$/.test(p);

export function readsSourceAsText(text) {
  if (!READ_CALL.test(text)) return false;
  return [...text.replace(SPECIFIER, "").matchAll(LITERAL)]
    .map((m) => m[2])
    .some((l) => isSourcePath(l) && !/(^|\/)prisma\/migrations\//.test(l));
}

// gate-convergence-v2 AC-6: a survivor sitting inside a
// `logger.<m>(`/`this.logger.<m>(`/`console.<m>(` call or an `@Api<X>(`
// decorator's parentheses is arid — killing it proves nothing. The call may
// span several lines; the balance is tracked from the opener, up to 30 lines
// above the target. An opener further than that is NOT arid — errs on the
// side of blocking. Strings and comments are masked first (round 1: a `(` in
// a log message or a commented-out opener made live code arid). With the
// mutant's 1-based `column`, the opener line counts only past the opener;
// without it, only when nothing but the call sits before the opener.
const ARID_OPENER = /(?:\bthis\.logger\.\w+|\blogger\.\w+|\bconsole\.\w+|@Api\w+)\(/;
const ARID_WINDOW = 30;

// Where a `/` opens a regex literal instead of dividing: at the start of the
// text, after one of these punctuators, or after one of these keywords.
const REGEX_AFTER_PUNCT = new Set("(,=:[!&|?{};+-*%<>~^".split(""));
const REGEX_AFTER_WORD = new Set(["return", "typeof", "case", "in", "of", "void", "await", "yield", "delete", "new"]);

export function regexCanStart(text, prevIdx, prevLiteral) {
  if (prevLiteral) return false; // `'a' / 2`: a closed literal is a value
  if (prevIdx === -1) return true;
  const p = text[prevIdx];
  if (REGEX_AFTER_PUNCT.has(p)) return true;
  if (!/[\w$]/.test(p)) return false;
  let k = prevIdx;
  while (k > 0 && /[\w$]/.test(text[k - 1])) k--;
  return REGEX_AFTER_WORD.has(text.slice(k, prevIdx + 1));
}

// Same text, same line and column positions, with every string literal's,
// regex literal's and comment's characters blanked (newlines kept). Template
// `${…}` is blanked too: a paren there never balances the call around it.
// Regex too (round 2: `/\(/` or `/https?:\/\//` in a log call left the call
// open and made the live code after it arid). Division stays code.
export function maskCode(text) {
  let out = "";
  let mode = null; // "'" | '"' | "`" | "//" | "/*" | "re"
  let inClass = false; // inside a regex `[...]`, where `/` does not close it
  let prevIdx = -1; // last non-space code character
  let prevLiteral = false; // a string/template/regex closed after prevIdx
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const next = text[i + 1];
    if (mode === null) {
      if (c === "/" && next === "/") mode = "//";
      else if (c === "/" && next === "*") mode = "/*";
      else if (c === "'" || c === '"' || c === "`") mode = c;
      else if (c === "/" && regexCanStart(text, prevIdx, prevLiteral)) {
        mode = "re";
        inClass = false;
      } else if (!/\s/.test(c)) {
        prevIdx = i;
        prevLiteral = false;
      }
      out += mode === null ? c : " ";
      if (mode === "//" || mode === "/*") {
        out += " ";
        i++;
      }
      continue;
    }
    if (c === "\n") {
      out += "\n";
      // A regex never spans lines: an unclosed one was a misread division.
      if (mode === "//" || mode === "'" || mode === '"' || mode === "re") mode = null;
      continue;
    }
    if ((mode === "'" || mode === '"' || mode === "`" || mode === "re") && c === "\\") {
      out += next === "\n" ? " \n" : "  ";
      i++;
      continue;
    }
    if (mode === "/*" && c === "*" && next === "/") {
      out += "  ";
      i++;
      mode = null;
      continue;
    }
    if (mode === "re") {
      if (c === "[") inClass = true;
      else if (c === "]") inClass = false;
      else if (c === "/" && !inClass) {
        mode = null;
        prevLiteral = true;
      }
      out += " ";
      continue;
    }
    if (mode === c) {
      mode = null;
      prevLiteral = true;
    }
    out += " ";
  }
  return out;
}

export function isAridLine(sourceText, line, column = null) {
  const lines = maskCode(sourceText).split("\n");
  const idx = line - 1;
  if (idx < 0 || idx >= lines.length) return false;
  for (let start = idx; start >= 0 && idx - start <= ARID_WINDOW; start--) {
    const m = ARID_OPENER.exec(lines[start]);
    if (!m) continue;
    const open = m.index + m[0].length - 1; // the call's `(`
    if (start === idx) {
      const past = column === null ? /^\s*(?:await\s+|void\s+)?$/.test(lines[idx].slice(0, m.index)) : column - 1 > open;
      if (!past) continue;
    }
    let depth = 0;
    let closedAt = -1;
    for (let li = start; li < lines.length && closedAt === -1; li++) {
      const from = li === start ? open : 0;
      for (let k = from; k < lines[li].length; k++) {
        const ch = lines[li][k];
        if (ch === "(") depth++;
        else if (ch === ")" && --depth === 0) {
          closedAt = li;
          break;
        }
      }
    }
    if (closedAt !== -1 && closedAt >= idx) return true;
  }
  return false;
}

// A `NoTest` entry stands for a whole untested range: it is arid only when
// every non-blank line of it is (round 1: a log line first hid the block).
function aridRange(sourceText, first, last) {
  const lines = sourceText.split("\n");
  for (let n = first; n <= last; n++) {
    if (!(lines[n - 1] ?? "").trim()) continue;
    if (!isAridLine(sourceText, n)) return false;
  }
  return true;
}

// A `Survived` mutant no test completed against (`testsCompleted: 0`) is a
// runner failure, not a survivor: nothing ran, so nothing was proven
// (fix gate-mutate-survivor-zero-tests). Strictly 0 — a report without the
// field still counts its survivors.
const isPhantom = (m) => m.status === "Survived" && m.testsCompleted === 0;

// Survivors of one package's Stryker JSON report, as repo-relative paths.
// `Ignored` counts: it is what `// Stryker disable` produces, and a fix must
// not silence the proof that way.
export function survivors(report, pkg, pkgDir = null) {
  return mutantsOf(report, pkg, pkgDir, (m) => !KILLED.has(m.status) && !isPhantom(m));
}

// The phantoms of one package's report, in the shape survivors() uses.
export function phantomSurvivors(report, pkg, pkgDir = null) {
  return mutantsOf(report, pkg, pkgDir, isPhantom);
}

const relFile = (file, pkgDir) => (isAbsolute(file) && pkgDir ? relative(pkgDir, file) : file);

// fix gate-mutate-phantom-rerun: a phantom comes from vitest's `bail: 1`
// discarding every result on a fresh worker's first run. The retry mutates
// only the phantoms, with bail disabled. Report columns are 1-based, the
// `--mutate` range's 0-based (Babel), and Stryker mutates only nodes wholly
// inside a range — a line-only range misses a multi-line BlockStatement.
export function phantomRanges(report, pkgDir = null) {
  const out = new Set();
  for (const [file, data] of Object.entries(report?.files || {})) {
    const rel = relFile(file, pkgDir);
    if (isAbsolute(rel) || rel === ".." || rel.startsWith("../")) continue;
    for (const m of data.mutants || []) {
      if (!isPhantom(m)) continue;
      const s = m.location?.start;
      const e = m.location?.end;
      if (!s || typeof s.line !== "number") continue;
      const col = (c) => Number.isInteger(c) && c >= 1;
      out.add(
        e && typeof e.line === "number" && col(s.column) && col(e.column)
          ? `${rel}:${s.line}:${s.column - 1}-${e.line}:${e.column - 1}`
          : `${rel}:${s.line}-${e?.line ?? s.line}`
      );
    }
  }
  return [...out].sort();
}

// One mutant's identity across two Stryker runs: ids are renumbered, so it is
// the file, the exact location, the mutator and the replacement.
const mutantKey = (rel, m) =>
  JSON.stringify([
    rel,
    m.location?.start?.line ?? null,
    m.location?.start?.column ?? null,
    m.location?.end?.line ?? null,
    m.location?.end?.column ?? null,
    m.mutatorName ?? null,
    m.replacement ?? null,
  ]);

// `first` with each phantom's status/testsCompleted taken from its match in
// `retry`. Retry mutants that match no phantom change nothing. Pure.
export function mergePhantomRetry(first, retry, pkgDir = null) {
  const merged = structuredClone(first);
  if (isPlain(retry?.testFiles) && !isPlain(merged.testFiles)) merged.testFiles = {};
  const carry = isPlain(retry?.testFiles) ? testIdMapper(merged.testFiles, retry.testFiles) : (m) => m;
  const verdicts = new Map();
  for (const [file, data] of Object.entries(retry?.files || {})) {
    const rel = relFile(file, pkgDir);
    for (const m of data.mutants || []) {
      const k = mutantKey(rel, m);
      if (!verdicts.has(k)) verdicts.set(k, m);
    }
  }
  for (const [file, data] of Object.entries(merged?.files || {})) {
    const rel = relFile(file, pkgDir);
    for (const m of data.mutants || []) {
      if (!isPhantom(m)) continue;
      const v = verdicts.get(mutantKey(rel, m));
      if (!v) continue;
      m.status = v.status;
      if ("testsCompleted" in v) m.testsCompleted = v.testsCompleted;
      else delete m.testsCompleted;
      // The retry's tests are the ones that judged it: carry them with the verdict.
      if (Array.isArray(v.killedBy) || Array.isArray(v.coveredBy)) {
        const c = carry(structuredClone(v));
        if (Array.isArray(c.killedBy)) m.killedBy = c.killedBy;
        if (Array.isArray(c.coveredBy)) m.coveredBy = c.coveredBy;
      }
    }
  }
  return merged;
}

// Where each first-run phantom landed after the merge, as `path:line` lists.
function retryBuckets(first, merged, pkg, pkgDir) {
  const b = { killed: [], survived: [], phantoms: [] };
  for (const [file, data] of Object.entries(first?.files || {})) {
    const rel = relFile(file, pkgDir);
    (data.mutants || []).forEach((m, i) => {
      if (!isPhantom(m)) return;
      const now = merged.files[file].mutants[i];
      const at = `${pkg}/${rel}:${m.location?.start?.line ?? null}`;
      if (isPhantom(now)) b.phantoms.push(at);
      else if (KILLED.has(now.status)) b.killed.push(at);
      else b.survived.push(at);
    });
  }
  return b;
}

function mutantsOf(report, pkg, pkgDir, keep) {
  const out = [];
  for (const [file, data] of Object.entries(report?.files || {})) {
    const rel = relFile(file, pkgDir);
    for (const m of data.mutants || []) {
      if (!keep(m)) continue;
      out.push({
        path: `${pkg}/${rel}`,
        line: m.location?.start?.line ?? null,
        column: m.location?.start?.column ?? null,
        status: m.status,
        mutator: m.mutatorName,
        replacement: m.replacement ?? null,
        ...(m.status === "RuntimeError" ? { reason: RUNTIME_ERROR_REASON } : {}),
      });
    }
  }
  return out;
}

const GREMLINS_KILLED = new Set(["KILLED", "TIMED OUT"]);
const GREMLINS_LIVE = new Set(["LIVED", "NOT COVERED"]);
// SKIPPED: a mutant gremlins found outside `--diff` — not the item's, unless the
// plan says its line changed (then gremlins' ranges missed that line).
const GREMLINS_SKIPPED = "SKIPPED";

// A gremlins file name as a path relative to the module: no `./`, no host path.
function gremlinsRel(name, prefix) {
  let f = String(name).replaceAll("\\", "/");
  if (isAbsolute(f)) {
    const marker = `/${prefix}/`;
    const at = f.indexOf(marker);
    const src = /\/((?:cmd|pkg)\/.*)$/.exec(f);
    f = at !== -1 ? f.slice(at + marker.length) : src ? src[1] : f.slice(f.lastIndexOf("/") + 1);
  }
  f = f.replace(/^(\.\/)+/, "");
  return f.startsWith(`${prefix}/`) ? f.slice(prefix.length + 1) : f;
}

/**
 * parseGremlinsReport(jsonText, prefix) → { survivors, killed, notRun, skipped, reported }
 * fix gate-runs-go-submodule AC-11 (gremlins v0.6.0 report: files[].file_name,
 * mutations[].line/status). Paths come out as `<prefix>/<module-relative>`.
 * NOT VIABLE is dropped; SKIPPED (outside `--diff`) goes to `skipped`, never
 * `notRun`; every entry keeps its status. `reported`: every file the report
 * lists a mutant of, whatever its status — the files gremlins analysed
 * (fix go-full-run-coverage, D).
 * @param {string} jsonText gremlins JSON report
 * @param {string} prefix repo prefix of the module
 */
export function parseGremlinsReport(jsonText, prefix) {
  let report;
  try {
    report = JSON.parse(jsonText);
  } catch {
    report = null;
  }
  if (!report || typeof report !== "object" || !Array.isArray(report.files)) throw new Error("gremlins wrote no report");
  const survivors = [];
  const killed = [];
  const notRun = [];
  const skipped = [];
  const reported = new Set();
  const seen = { survivors: new Set(), notRun: new Set(), skipped: new Set() };
  for (const file of report.files) {
    const path = `${prefix}/${gremlinsRel(file?.file_name ?? "", prefix)}`;
    for (const m of file?.mutations ?? []) {
      reported.add(path);
      const line = m.line ?? null;
      const entry = { path, line, status: m.status, mutator: m.type ?? null, replacement: null };
      if (m.status === "NOT VIABLE") continue;
      if (GREMLINS_KILLED.has(m.status)) killed.push(entry);
      else {
        const bucket = GREMLINS_LIVE.has(m.status) ? "survivors" : m.status === GREMLINS_SKIPPED ? "skipped" : "notRun";
        const k = `${path}:${line}`;
        if (seen[bucket].has(k)) continue;
        seen[bucket].add(k);
        ({ survivors, notRun, skipped })[bucket].push(entry);
      }
    }
  }
  return { survivors, killed, notRun, skipped, reported: [...reported] };
}

// The tokens gremlins v0.6.0 mutates with its default mutators
// (internal/configuration/mutantenabled.go: arithmetic-base,
// conditionals-boundary, conditionals-negation, increment-decrement,
// invert-negatives). The others (bitwise, logical, assignments, loop control)
// are off unless a `.gremlins.*` file turns them on.
const GREMLINS_DEFAULT_SITES = new Set(["+", "-", "*", "/", "%", "==", "!=", "<", "<=", ">", ">=", "++", "--"]);

/**
 * parseGremlinsSites(jsonText, prefix) → { files: Map<path, { sites } | { error }>, config }
 * Fix gate-mutate-go-no-mutable-sites: the output of gremlins-sites.go, keyed
 * `<prefix>/<module-relative>` like parseGremlinsReport. `sites` keeps only
 * the tokens gremlins would mutate in that run: the default ones, or — when
 * the module holds a gremlins config, which may turn any mutator on — every
 * token gremlins maps. Throws on anything else.
 * @param {string} jsonText gremlins-sites output
 * @param {string} prefix repo prefix of the module
 */
export function parseGremlinsSites(jsonText, prefix) {
  let out;
  try {
    out = JSON.parse(jsonText);
  } catch {
    out = null;
  }
  if (!out || out.version !== 1 || !Array.isArray(out.config) || !out.files || typeof out.files !== "object") throw new Error("gremlins-sites wrote no site list");
  const anyToken = out.config.length > 0;
  const files = new Map();
  for (const [rel, entry] of Object.entries(out.files)) {
    const path = `${prefix}/${gremlinsRel(rel, prefix)}`;
    if (typeof entry?.error === "string") {
      files.set(path, { error: entry.error });
      continue;
    }
    const sites = (Array.isArray(entry?.sites) ? entry.sites : [])
      .filter(([, tok]) => anyToken || GREMLINS_DEFAULT_SITES.has(tok))
      .map(([line, tok]) => ({ line, tok }));
    files.set(path, { sites });
  }
  return { files, config: out.config };
}

// Runs the planned mutation of one Go module: the plan's command, a node
// command through go-run.mjs; the report and the site list come back by file.
// The exit code of gremlins is ignored — a valid report decides. Reasons are short (R-5).
function runGremlins(root, id, command) {
  const dir = mkTempDir(join(tmpdir(), "gated-gremlins-"));
  const reportFile = join(dir, "report.json");
  const sitesFile = join(dir, "sites.json");
  try {
    const { program, args } = commandProgram(command);
    spawnSync(program, args, { cwd: root, stdio: "ignore", timeout: 35 * 60 * 1000, env: { ...process.env, GO_RUN_REPORT_FILE: reportFile, GO_RUN_SITES_FILE: sitesFile } });
    const text = existsSync(reportFile) ? readFileSync(reportFile, "utf8") : undefined;
    const report = parseGremlinsReport(text, id);
    const sites = parseGremlinsSites(existsSync(sitesFile) ? readFileSync(sitesFile, "utf8") : undefined, id);
    return { ...report, sites: sites.files, error: null };
  } catch (e) {
    return { survivors: [], killed: [], notRun: [], skipped: [], reported: [], sites: new Map(), error: String(e.message).split("\n")[0].replaceAll(root, ".") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// inRanges(id, planned) → (mutant) => bool: whether a parsed gremlins mutant
// (`<id>/<file>`, line) lies on a line the plan's `<file>:<a>-<b>` entries name.
function inRanges(id, planned) {
  const byFile = new Map();
  for (const r of planned ?? []) {
    const m = /^(.*):(\d+)-(\d+)$/.exec(r);
    if (!m) continue;
    const key = `${id}/${m[1]}`;
    if (!byFile.has(key)) byFile.set(key, []);
    byFile.get(key).push([Number(m[2]), Number(m[3])]);
  }
  return (mut) => (byFile.get(mut.path) ?? []).some(([a, b]) => mut.line >= a && mut.line <= b);
}

// The submodule commit `id` points at in `rev` (a commit or a tree), or null.
function gitlinkIn(root, rev, id) {
  if (!rev) return null;
  const r = runGit(["ls-tree", rev, "--", id], { cwd: root });
  return r.status === 0 ? (/^160000 commit ([0-9a-f]{7,40})\t/.exec(r.stdout)?.[1] ?? null) : null;
}

const goModuleIds = () => hookRegistry().filter((e) => e.runner === "go").map((e) => e.id);

// The changed lines inside the Go module `id` against `baseSha`, as
// diffLines-shaped entries `<id>/<path>`, through the fork's disarmed git
// (R-4); null when the module has no checkout with git to read them from.
function goModuleLines(root, id, baseSha) {
  const dir = join(root, id);
  if (!existsSync(join(dir, ".git"))) return null;
  return subDiffLines(root, dir, id, baseSha, forkGit(dir));
}

// Fix gate-runs-go-submodule (AC-10, R-4): the changed lines of each Go
// submodule against its gitlink at the merge-base of HEAD and `base`, as
// diffLines-shaped entries `<id>/<path>`. Unreadable (no checkout, no base
// gitlink) → no inner file.
export function goDiffLines(root, base = "development", ids = goModuleIds()) {
  const mergeBase = runGit(["merge-base", "HEAD", base], { cwd: root }).stdout.trim();
  return ids.flatMap((id) => goModuleLines(root, id, gitlinkIn(root, mergeBase, id)) ?? []);
}

// The parent diff sees a submodule as one gitlink: each Go module's gitlink
// entry in `files` gives way to the lines changed inside the module since
// `baseOf(id)`. A module with nothing to read (a copy without git, a commit
// its repository lacks) keeps its gitlink entry: the change stays listed
// (notMutated), never dropped.
// → { files, gitlinks }: gitlinks[id] = the base sha of each expanded module.
function expandGo(root, files, ids, baseOf) {
  const kept = [];
  const inner = [];
  const gitlinks = {};
  for (const f of files) {
    const base = ids.includes(f.path) ? baseOf(f.path) : null;
    const lines = ids.includes(f.path) ? goModuleLines(root, f.path, base) : null;
    if (!lines?.length) {
      kept.push(f);
      continue;
    }
    gitlinks[f.path] = base;
    inner.push(...lines);
  }
  return { files: [...kept, ...inner], gitlinks };
}

/**
 * mutationWindow(root, { from, to, bases, heads, goIds }) → { files, gitlinks }
 * The single source of what gate-mutate mutates: the parent diff of the
 * window (the base rule applied: its start is windowFrom's), where a Go
 * module counts only when its gitlink moved inside the window — then its
 * lines are diffed against the gitlink of the window's start, and that same
 * sha (gitlinks[id]) is the base `go-run.mjs mutate` gets.
 */
export function mutationWindow(root, { from, to, bases, heads, goIds }) {
  const start = windowFrom(root, from, bases.fromBase, bases.toBase, heads).from;
  return expandGo(root, diffLines(root, start, to), goIds, (id) => gitlinkIn(root, start, id));
}

export function mutationFiles(root, window) {
  return mutationWindow(root, window).files;
}

// The parent diff `files` with each Go gitlink entry replaced by the module's
// lines against its gitlink at the merge-base of HEAD and `base`.
export function withGoDiff(root, files, base = "development", ids = goModuleIds()) {
  const mergeBase = runGit(["merge-base", "HEAD", base], { cwd: root }).stdout.trim();
  return expandGo(root, files, ids, (id) => gitlinkIn(root, mergeBase, id)).files;
}

// R-10: the one criterion of "Stryker left this target behind" — the text on
// disk differs from the backup's and holds Stryker's instrumentation
// (`stryMutAct_`) or starts with a `// @ts-nocheck` line the backup does not
// have (the `disableTypeChecks` of every target of GATE_MUTATE_FILES). A clean
// target, or one the fixer edited since, is left as it is.
const firstLine = (text) => {
  const end = text.indexOf("\n");
  return end === -1 ? text : text.slice(0, end);
};
const NOCHECK = "// @ts-nocheck";
export function strykerLeftover(current, backup) {
  if (typeof current !== "string" || typeof backup !== "string" || current === backup) return false;
  return current.includes("stryMutAct_") || (firstLine(current) === NOCHECK && firstLine(backup) !== NOCHECK);
}

// Whether a backup key leaves its package (`..`, absolute, the package itself).
function outsidePackage(base, rel) {
  const r = relative(base, resolve(base, rel));
  return !r || r === ".." || r.startsWith(`..${sep}`) || isAbsolute(r);
}

// A backup still on disk means an earlier run died mid-Stryker. Put back only
// targets Stryker left behind (strykerLeftover) — the proof the mutant was
// never undone. A clean target was already restored (Stryker undoes its own
// in-place work on SIGTERM) and may hold the fixer's newer edit, which a
// blind restore would silently erase (fix gate-deferred, gate round 1).
// A backup only ever holds files of its own package: a key that leaves the
// package is forged or corrupt — nothing of that backup is restored, and the
// run fails (fix hooks-package-contracts).
export function restoreDeadRuns(root, registry) {
  const restored = [];
  const stale = [];
  const errors = [];
  for (const { id: pkg, dir } of registry) {
    const file = join(root, dir, BACKUP);
    if (!existsSync(file)) continue;
    let saved = {};
    try {
      saved = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      /* an unreadable backup restores nothing, but is still removed and reported */
    }
    const base = resolve(root, dir);
    const outside = Object.keys(saved ?? {}).filter((rel) => outsidePackage(base, rel));
    if (outside.length) {
      errors.push(...outside.map((rel) => `backup path outside package: ${rel} (${pkg}/${BACKUP})`));
      rmSync(file, { force: true });
      continue;
    }
    for (const [rel, text] of Object.entries(saved ?? {})) {
      const target = join(base, rel);
      const now = existsSync(target) ? readFileSync(target, "utf8") : null;
      if (now !== null && strykerLeftover(now, text)) {
        writeFileSync(target, text);
        restored.push(`${pkg}/${rel}`);
      } else stale.push(`${pkg}/${rel}`);
    }
    rmSync(file, { force: true });
  }
  return { restored, stale, errors };
}

// Fix heavy-queue-hotfix-priority-preempt (AC-14, AC-21): what a preempted
// heavy step left in the tree, put back before it exits 75 — so the re-run
// starts clean. Every package of the registry with no run of another live
// process: each backup key becomes exactly one of `restored` (strykerLeftover:
// rewritten from the backup), `discarded` (clean, missing, or edited since)
// or `refused` (leaves the package, or no text to write — never written); the
// backup and the runner's stryker-setup-<n>.js files are removed. A package
// another live gate-mutate works in is left untouched. Paths are repo-relative.
export function restoreAfterPreempt(root) {
  const out = { restored: [], discarded: [], refused: [] };
  const registry = loadPackages(root).entries;
  const live = new Set(liveRuns(root, registry).map((l) => l.pkg));
  const shown = (abs) => relative(root, abs).split(sep).join("/");
  for (const { id: pkg, dir } of registry) {
    if (live.has(pkg)) continue;
    const base = resolve(root, dir);
    const file = join(base, BACKUP);
    if (existsSync(file)) {
      let saved = null;
      try {
        saved = JSON.parse(readFileSync(file, "utf8"));
      } catch {
        saved = null; // unreadable: nothing to put back, the file still goes
      }
      const entries = saved && typeof saved === "object" && !Array.isArray(saved) ? Object.entries(saved) : [];
      for (const [rel, text] of entries) {
        if (outsidePackage(base, rel) || typeof text !== "string") {
          out.refused.push(isAbsolute(rel) ? rel : shown(resolve(base, rel)));
          continue;
        }
        const target = resolve(base, rel);
        const now = existsSync(target) ? readFileSync(target, "utf8") : null;
        if (now !== null && strykerLeftover(now, text)) {
          writeFileSync(target, text);
          out.restored.push(shown(target));
        } else out.discarded.push(shown(target));
      }
      rmSync(file, { force: true });
    }
    let names = [];
    try {
      names = readdirSync(base);
    } catch {
      names = [];
    }
    for (const name of names) if (/^stryker-setup-\d+\.js$/.test(name)) rmSync(join(base, name), { force: true });
  }
  return out;
}

// The file of a `--mutate` range: `a.ts:3-5` and `a.ts:3:0-5:2` both → `a.ts`.
const rangeFile = (r) => r.replace(/:\d+(?::\d+)?-\d+(?::\d+)?$/, "");

// ------------------------------------------------ premutate-server-fast: static mutants in 3 passes

// Pass 1 runs with ignoreStatic: a static mutant it did not judge is `Ignored` with this reason.
const STATIC_REASON = 'Static mutant (and "ignoreStatic" was enabled)';
// Where the Stryker `gate-progress` reporter writes, per worktree (repo-relative).
const PROGRESS_FILE = join(".claude", "state", "mutate-progress.json");

// AC-3: a mutant the restricted pass 2 must judge — a static one pass 1 left `Ignored` for
// ignoreStatic, or a hybrid static pass 1 judged only by its `coveredBy` (`Survived`).
const isRestrictedStatic = (m) =>
  m?.static === true && (m.status === "Survived" || (m.status === "Ignored" && m.statusReason === STATIC_REASON));

// The `--mutate` range of one mutant, 0-based columns like phantomRanges.
function mutantRange(rel, m) {
  const s = m.location?.start;
  const e = m.location?.end;
  if (!s || typeof s.line !== "number") return null;
  const col = (c) => Number.isInteger(c) && c >= 1;
  return e && typeof e.line === "number" && col(s.column) && col(e.column)
    ? `${rel}:${s.line}:${s.column - 1}-${e.line}:${e.column - 1}`
    : `${rel}:${s.line}-${e?.line ?? s.line}`;
}

const inPackage = (rel) => !(isAbsolute(rel) || rel === ".." || rel.startsWith("../"));

// AC-3, AC-4: the restricted set of a pass-1 report and its pass-2 groups — one group per identical
// set of own guards (`byFile`; a file with none, or no key, runs the full guard), in order of first
// appearance. `keys` and `ranges` are parallel; `narrow`: the group's guards are strictly fewer than
// the full guard, so a survivor still owes pass 3. Pure.
export function staticPlan(report, pkgDir, byFile, fullGuard) {
  const full = [...new Set(fullGuard ?? [])].sort();
  const restricted = [];
  const groups = new Map();
  for (const [file, data] of Object.entries(report?.files || {})) {
    const rel = relFile(file, pkgDir);
    if (!inPackage(rel)) continue;
    const own = Array.isArray(byFile?.[rel]) ? [...new Set(byFile[rel])].sort() : [];
    const tests = own.length ? own : full;
    for (const m of data.mutants || []) {
      if (!isRestrictedStatic(m)) continue;
      const range = mutantRange(rel, m);
      if (range === null) continue;
      const id = JSON.stringify(tests);
      if (!groups.has(id)) {
        const narrow = tests.length < full.length && tests.every((t) => full.includes(t));
        groups.set(id, { tests, ranges: [], keys: [], narrow });
      }
      const key = mutantKey(rel, m);
      restricted.push(key);
      groups.get(id).ranges.push(range);
      groups.get(id).keys.push(key);
    }
  }
  return { restricted, groups: [...groups.values()] };
}

// Mutants of a report by identity (file, position, mutator, replacement).
function byIdentity(report, pkgDir) {
  const out = new Map();
  for (const [file, data] of Object.entries(report?.files || {})) {
    const rel = relFile(file, pkgDir);
    for (const m of data.mutants || []) {
      const k = mutantKey(rel, m);
      if (!out.has(k)) out.set(k, m);
    }
  }
  return out;
}

// AC-4, AC-5, R-1: `first` (pass 1) with the final verdict of each restricted static: pass 2's when
// it is dead (`Killed`, `Timeout`, `CompileError`) or `Ignored`; else pass 3's (`full`) when it has
// the mutant; else pass 2's. `restricted` is the list of pass-2 reports (or one). A static pass 2
// did not return stays as pass 1 left it and is listed in `missing` (`file:line`). Mutants of the
// runs that are not in the restricted set are dropped. Pure; never throws.
export function mergeStaticPasses({ first, restricted, full, pkgDir = null }) {
  const merged = structuredClone(first);
  if (!isPlain(merged.testFiles)) merged.testFiles = {};
  const source = (report) => {
    const carry = isPlain(report?.testFiles) ? testIdMapper(merged.testFiles, report.testFiles) : (m) => m;
    return { index: byIdentity(report, pkgDir), carry };
  };
  const second = (Array.isArray(restricted) ? restricted : restricted ? [restricted] : []).map(source);
  const third = full ? source(full) : null;
  const find = (list, key) => {
    for (const s of list) {
      const v = s.index.get(key);
      if (v) return s.carry(structuredClone(v));
    }
    return null;
  };
  const missing = [];
  for (const [file, data] of Object.entries(merged.files || {})) {
    const rel = relFile(file, pkgDir);
    for (const m of data.mutants || []) {
      if (!isRestrictedStatic(m)) continue;
      const key = mutantKey(rel, m);
      let v = find(second, key);
      if (!v) {
        missing.push(`${rel}:${m.location?.start?.line ?? null}`);
        continue;
      }
      if (!KILLED.has(v.status) && v.status !== "Ignored" && third) v = find([third], key) ?? v;
      m.status = v.status;
      if (v.statusReason === undefined) delete m.statusReason;
      else m.statusReason = v.statusReason;
      if ("testsCompleted" in v) m.testsCompleted = v.testsCompleted;
      else delete m.testsCompleted;
      m.killedBy = v.killedBy ?? [];
      m.coveredBy = v.coveredBy ?? [];
      if ("duration" in v) m.duration = v.duration;
    }
  }
  return { report: merged, missing };
}

// AC-18: a hybrid static (`static`, with a `coveredBy`) that pass 1 killed ran only the tests that
// cover it: when those lack a test of the report, its `killedBy` is incomplete. Marks it in place;
// true when it marked any.
// On a resume a mutant put back from the progress file (`progress-<n>` id) is judged by its entry's
// coveredBy against the guard of pass 1 (`guard`, the test files it ran): the report then holds only the
// tests the entries name, so a guard file none of the entry's tests belong to means a test it never ran.
function markHybrids(report, guard = [], pkgDir = null) {
  const all = new Set();
  const fileOf = new Map();
  for (const [file, data] of Object.entries(isPlain(report?.testFiles) ? report.testFiles : {})) {
    for (const t of Array.isArray(data?.tests) ? data.tests : []) {
      if (!isPlain(t)) continue;
      all.add(String(t.id));
      fileOf.set(String(t.id), relFile(file, pkgDir));
    }
  }
  const guardFiles = [...new Set((Array.isArray(guard) ? guard : []).map((g) => relFile(g, pkgDir)))];
  let marked = false;
  for (const data of Object.values(report?.files || {})) {
    for (const m of data.mutants || []) {
      if (m?.static !== true || !KILLED.has(m.status) || !Array.isArray(m.coveredBy) || !m.coveredBy.length) continue;
      const cov = new Set(m.coveredBy.map(String));
      const ran = new Set([...cov].map((id) => fileOf.get(id)));
      const lacksTest = [...all].some((id) => !cov.has(id));
      const lacksGuard = String(m.id).startsWith("progress-") && guardFiles.some((f) => !ran.has(f));
      if (!lacksTest && !lacksGuard) continue;
      m.partialKilledBy = true;
      marked = true;
    }
  }
  return marked;
}

// `report` without the mutants `drop` names (same order otherwise).
function withoutMutants(report, drop) {
  const out = structuredClone(report);
  for (const data of Object.values(out?.files || {})) data.mutants = (data.mutants || []).filter((m) => !drop(m));
  return out;
}

// `original` with every mutant `drop` names still as it was and the others taken, in order, from
// `view` (the same report minus the dropped ones, after a phantom merge).
function putBack(original, view, drop) {
  const out = structuredClone(original);
  for (const [file, data] of Object.entries(out?.files || {})) {
    const kept = view?.files?.[file]?.mutants || [];
    let i = 0;
    data.mutants = (data.mutants || []).map((m) => (drop(m) ? m : (kept[i++] ?? m)));
  }
  return out;
}

// ------------------------------------------------ premutate-server-fast: the per-mutant progress (AC-12 to AC-14)

const PROGRESS_FORMAT = 1;
const PROGRESS_STATUSES = new Set(["Killed", "Survived", "NoCoverage", "Timeout", "CompileError", "RuntimeError", "Ignored", "Pending"]);
const SHA256 = /^[0-9a-f]{64}$/;
// A column past the end of any line: a range that runs to the end of its last line.
const COLUMN_END = 1000000;
const progressFile = (root) => join(root, PROGRESS_FILE);
const isLocation = (l) => isPlain(l) && isPlain(l.start) && Number.isInteger(l.start.line) && isPlain(l.end) && Number.isInteger(l.end.line);
const isNames = (v) => Array.isArray(v) && v.every((x) => typeof x === "string");

function validEntry(e) {
  return (
    isPlain(e) &&
    typeof e.key === "string" &&
    typeof e.pkg === "string" &&
    typeof e.file === "string" &&
    isLocation(e.location) &&
    typeof e.mutatorName === "string" &&
    typeof e.replacement === "string" &&
    PROGRESS_STATUSES.has(e.status) &&
    Number.isInteger(e.pass) &&
    e.pass >= 1 &&
    e.pass <= 3 &&
    isNames(e.killedBy) &&
    isNames(e.coveredBy) &&
    typeof e.testsCompleted === "number"
  );
}

function validProgress(p) {
  const w = p.window;
  return (
    typeof p.root === "string" &&
    typeof p.item === "string" &&
    isPlain(w) &&
    Number.isInteger(w.round) &&
    Number.isInteger(w.rewinds) &&
    typeof w.mode === "string" &&
    typeof p.tree === "string" &&
    typeof p.configHash === "string" &&
    isPlain(p.strykerVersions) &&
    isPlain(p.plan) &&
    Object.values(p.plan).every(isNames) &&
    (p.mutants === undefined || isPlain(p.mutants)) &&
    Array.isArray(p.entries) &&
    p.entries.every(validEntry)
  );
}

// AC-14: the progress file of the worktree. `{ progress: null }` when there is none, `{ progress }` when it
// is whole, `{ discardedReason }` (`corrupt` or `format`) when it cannot be used. Never throws.
export function readProgress(root) {
  const file = progressFile(root);
  if (!existsSync(file)) return { progress: null };
  let data;
  try {
    data = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return { discardedReason: "corrupt" };
  }
  if (!isPlain(data)) return { discardedReason: "corrupt" };
  if (data.format !== PROGRESS_FORMAT) return { discardedReason: Number.isInteger(data.format) ? "format" : "corrupt" };
  return validProgress(data) ? { progress: data } : { discardedReason: "corrupt" };
}

const sameWindow = (a, b) =>
  isPlain(a) &&
  isPlain(b) &&
  a.round === b.round &&
  a.from === b.from &&
  a.rewinds === b.rewinds &&
  (a.toBase ?? null) === (b.toBase ?? null) &&
  a.mode === b.mode;

// AC-12, AC-14: what of a progress file this run may reuse. `current` is the header of the run of now
// (`root`, `item`, `window`, `configHash`, `strykerVersions`, `plan` = the planned keys of each package that
// runs). `{ discardedReason }` — other worktree, item, Stryker version or configuration: nothing is used;
// `{ resume: [], discarded }` — another window; else `{ resume, discarded }`: the entries of a package of the
// run and of its plan, minus the ones that are never a verdict (a phantom, a key the plan lists twice).
export function progressPlan({ progress, current }) {
  if (!isPlain(progress) || !isPlain(current)) return { discardedReason: "corrupt" };
  if (progress.root !== current.root) return { discardedReason: "other-worktree" };
  if (progress.item !== current.item) return { discardedReason: "other-item" };
  const versions = isPlain(current.strykerVersions) ? current.strykerVersions : {};
  const saved = isPlain(progress.strykerVersions) ? progress.strykerVersions : {};
  if (Object.keys(versions).some((p) => Object.hasOwn(saved, p) && saved[p] !== versions[p])) return { discardedReason: "stryker-version" };
  if (progress.configHash !== current.configHash) return { discardedReason: "config-changed" };
  const entries = Array.isArray(progress.entries) ? progress.entries : [];
  if (!sameWindow(progress.window, current.window)) return { resume: [], discarded: entries.length };
  const plans = isPlain(current.plan) ? current.plan : {};
  const resume = [];
  let discarded = 0;
  for (const e of entries) {
    if (!Object.hasOwn(plans, e.pkg) || (plans[e.pkg].length && !plans[e.pkg].includes(e.key))) discarded++;
    else if (!isPhantom(e)) resume.push(e);
  }
  return { resume, discarded };
}

const emptyReport = () => ({ schemaVersion: "1.0", thresholds: { high: 80, low: 60 }, files: {}, testFiles: {} });
const entryIdentity = (e, pkgDir) => mutantKey(relFile(e.file, pkgDir), e);

// AC-12: `report` with the mutants of the progress entries put back — each mutant (identity: file, position,
// mutator, replacement) as its entry of the highest pass, or of `pass` alone; one the report already holds
// stays as the report has it. `killedBy` and `coveredBy` go from test names (`file › test`) to the ids of the
// report's own `testFiles` (a test it lacks is added). Pure; never throws.
export function mergeProgress({ report, progress, pass = null, pkgDir = null }) {
  const merged = isPlain(report) ? structuredClone(report) : emptyReport();
  if (!isPlain(merged.files)) merged.files = {};
  if (!isPlain(merged.testFiles)) merged.testFiles = {};
  const best = new Map();
  for (const e of Array.isArray(progress?.entries) ? progress.entries : []) {
    if (pass !== null && e.pass !== pass) continue;
    const id = entryIdentity(e, pkgDir);
    if (!best.has(id) || e.pass > best.get(id).pass) best.set(id, e);
  }
  const have = new Set();
  const fileKey = new Map();
  for (const [file, data] of Object.entries(merged.files)) {
    const rel = relFile(file, pkgDir);
    fileKey.set(rel, file);
    for (const m of data?.mutants ?? []) have.add(mutantKey(rel, m));
  }
  const names = {};
  for (const e of best.values()) {
    for (const name of [...e.killedBy, ...e.coveredBy]) {
      const at = name.indexOf(TEST_KEY_SEP);
      const file = at < 0 ? "" : name.slice(0, at);
      names[file] ??= { tests: [] };
      if (!names[file].tests.some((t) => t.id === name)) names[file].tests.push({ id: name, name: at < 0 ? name : name.slice(at + TEST_KEY_SEP.length) });
    }
  }
  const carry = testIdMapper(merged.testFiles, names);
  let n = 0;
  for (const [id, e] of best) {
    if (have.has(id)) continue;
    const rel = relFile(e.file, pkgDir);
    if (!fileKey.has(rel)) {
      let source = "";
      try {
        if (pkgDir) source = readFileSync(join(pkgDir, rel), "utf8");
      } catch {
        /* the source is only for the page */
      }
      fileKey.set(rel, rel);
      merged.files[rel] = { language: /\.tsx?$/.test(rel) ? "typescript" : "javascript", source, mutants: [] };
    }
    const m = {
      id: `progress-${n++}`,
      mutatorName: e.mutatorName,
      replacement: e.replacement,
      status: e.status,
      testsCompleted: e.testsCompleted,
      location: structuredClone(e.location),
      killedBy: [...e.killedBy],
      coveredBy: [...e.coveredBy],
      duration: e.duration ?? 0,
    };
    if (typeof e.statusReason === "string") m.statusReason = e.statusReason;
    if (e.static === true) m.static = true;
    merged.files[fileKey.get(rel)].mutants.push(carry(m));
  }
  return merged;
}

// The mutant a plan key stands for: from the header's `mutants` map (what the reporter wrote) or, for a
// positional key `<pkg>/<file>:<line>:<column>:<mutator>:<replacement>`, from the key itself (its end is
// then the end of its line). Null when neither says.
function keyParts(progress, pkg, key) {
  const known = progress.mutants?.[key];
  if (isPlain(known) && typeof known.file === "string" && isLocation(known.location)) return known;
  const rest = key.startsWith(`${pkg}/`) ? key.slice(pkg.length + 1) : null;
  const m = rest === null ? null : /^(.+?):(\d+):(\d+):([A-Za-z]+):([\s\S]*)$/.exec(rest);
  if (!m) return null;
  const line = Number(m[2]);
  return { file: m[1], location: { start: { line, column: Number(m[3]) }, end: { line, column: COLUMN_END } }, mutatorName: m[4], replacement: m[5] };
}

// The key a mutant has at another place, in the form the old key had. `parts` is in report form (one-based,
// as the reporter writes `mutants`); a sha256 key is the identity of Stryker's plan form (`schemaIdentity`).
function movedKey(pkg, key, parts) {
  if (SHA256.test(key)) {
    return schemaIdentity({ fileName: parts.file, mutatorName: parts.mutatorName, replacement: parts.replacement, location: parts.location });
  }
  return `${pkg}/${parts.file}:${parts.location.start.line}:${parts.location.start.column}:${parts.mutatorName}:${parts.replacement}`;
}

const atLines = (location, images) => ({ start: { ...location.start, line: images[0] }, end: { ...location.end, line: images.at(-1) } });
// Whole-line column ranges of `file:line` entries (a column range reaches nodes a line range misses).
const wholeLines = (lines) =>
  toSortedRanges(lines).map((r) => {
    const m = RANGE.exec(r);
    return `${m[1]}:${m[2]}:0-${m[3]}:${COLUMN_END}`;
  });
const ZERO_HASH = "0".repeat(64);

// AC-12, AC-13: what one package of the run takes from the progress. `kept`: the entries it keeps (moved to
// the lines of now), `ask`: the ranges Stryker gets for pass 1 (null: the whole window), `plan`/`mutants`: the
// planned keys it carries into the new file, `discarded`: verdicts of mutants that no longer exist.
function resumePackage({ root, pkg, progress, entries, window, same, changed, registry, mutateSample, from, round }) {
  const dir = join(root, pkg);
  const legacy = (discarded = 0) => ({ kept: [], ask: null, plan: [], mutants: {}, discarded });
  if (!entries.length) return legacy();
  const planKeys = progress.plan[pkg] ?? [];
  const files = new Set(window.map(rangeFile));
  let headers = {};
  if (!same) {
    if (changed === null || !planKeys.length) return legacy();
    const mine = changed.filter((f) => entryOf(f.path, registry)?.id === pkg);
    const installed = strykerVersion(root, pkg);
    // The reasons that reset a package in the carry — a config or a guard change, never a stale mark.
    const mark = JSON.stringify({ tree: progress.tree, from, round, mutateSample, mutated: [], leftOut: [], report: ZERO_HASH, strykerVersion: installed });
    if (packageReset({ mark, reportHash: ZERO_HASH, baseTree: progress.tree, from, mutateSample, changed: mine, registry, strykerVersion: installed }) !== null) return legacy();
    headers = Object.fromEntries(mine.map((f) => [f.path.slice(pkg.length + 1), f.headers ?? []]));
  }
  // No plan was recorded (Stryker died before it was ready): the lines no entry judged are the window left.
  if (!planKeys.length) {
    const judged = new Set();
    for (const e of entries) {
      if (e.pass !== 1) continue;
      const rel = relFile(e.file, dir);
      for (let l = e.location.start.line; l <= e.location.end.line; l++) judged.add(`${rel}:${l}`);
    }
    const left = rangeLines(window).filter((l) => !judged.has(l));
    return { kept: entries, ask: judged.size ? toSortedRanges(left) : null, plan: [], mutants: {}, discarded: 0 };
  }
  const own = new Map();
  for (const e of entries) own.set(e.key, [...(own.get(e.key) ?? []), e]);
  const asked = new Set();
  const rejudge = new Set();
  const kept = [];
  const plan = [];
  const mutants = {};
  let discarded = 0;
  for (const key of new Set(planKeys)) {
    const mine = own.get(key) ?? [];
    const parts = keyParts(progress, pkg, key);
    if (!parts) return legacy();
    const rel = relFile(parts.file, dir);
    if (!files.has(rel)) {
      discarded += mine.length;
      continue;
    }
    // A key the plan lists twice names two mutants: its verdicts are ambiguous, so none is reused.
    const judged = mine.some((e) => e.pass === 1) && planKeys.indexOf(key) === planKeys.lastIndexOf(key);
    if (same) {
      if (judged) kept.push(...mine);
      else asked.add(mutantRange(rel, parts));
      continue;
    }
    const fate = spanFate(headersOf(headers, rel), parts.location.start.line, parts.location.end.line);
    const shown = fate.images.filter((x) => x !== null);
    if (!shown.length) {
      discarded += mine.length;
      continue;
    }
    const final = mine.reduce((a, b) => (b.pass > a.pass ? b : a), mine[0]);
    const dead = final !== undefined && (KILLED.has(final.status) || final.status === "Ignored");
    if (fate.touched || (judged && !dead)) {
      for (const l of shown) rejudge.add(`${rel}:${l}`);
      if (fate.lo !== null) for (let l = fate.lo; l <= fate.hi; l++) rejudge.add(`${rel}:${l}`);
      continue;
    }
    const at = { ...parts, location: atLines(parts.location, fate.images) };
    const key2 = movedKey(pkg, key, at);
    plan.push(key2);
    if (isPlain(progress.mutants?.[key])) mutants[key2] = at;
    if (judged) kept.push(...mine.map((e) => ({ ...e, key: key2, location: atLines(e.location, fate.images) })));
    else asked.add(mutantRange(rel, at));
  }
  if (!same) {
    // A line with no counterpart in the old tree is new code: whole-line ranges, as the carry remutates it.
    for (const l of rangeLines(window)) {
      const { file, n } = splitLine(l);
      if (mapNewLine(headersOf(headers, file), n) === null) rejudge.add(l);
    }
  }
  const ask = kept.length ? [...asked, ...wholeLines([...rejudge])] : null;
  return { kept, ask, plan: same ? planKeys : plan, mutants: same ? Object.fromEntries(planKeys.filter((k) => isPlain(progress.mutants?.[k])).map((k) => [k, progress.mutants[k]])) : mutants, discarded };
}

// AC-12, AC-13, AC-14: reads the progress of the worktree and decides, per package of the run, what is reused.
// `doc` is the file to write before Stryker runs (header of now + the entries kept), `perPkg[pkg]` what
// runPackage gets (`pass1`, `entries`), `field` the `progress` output (no zeros).
function planResume({ root, current, pkgs, windows, registry, mutateSample, from, round }) {
  const header = (plan = {}, mutants = {}, entries = []) => ({ format: PROGRESS_FORMAT, ...current, plan, mutants, entries });
  const fresh = (field = {}) => ({ doc: header(Object.fromEntries(pkgs.map((p) => [p, []]))), perPkg: {}, field });
  const read = readProgress(root);
  if (read.discardedReason) return fresh({ discardedReason: read.discardedReason });
  const { progress } = read;
  if (!progress) return fresh();
  const plans = Object.fromEntries(pkgs.map((p) => [p, progress.plan[p] ?? []]));
  const decided = progressPlan({ progress, current: { ...current, plan: plans } });
  if (decided.discardedReason) return fresh({ discardedReason: decided.discardedReason });
  let discarded = decided.discarded;
  const same = progress.tree === current.tree;
  let changed = null;
  if (!same) {
    try {
      changed = diffLines(root, progress.tree, current.tree, { headers: true });
    } catch {
      changed = null;
    }
  }
  const perPkg = {};
  const plan = {};
  const mutants = {};
  const entries = [];
  for (const pkg of pkgs) {
    const r = resumePackage({ root, pkg, progress, entries: decided.resume.filter((e) => e.pkg === pkg), window: windows[pkg], same, changed, registry, mutateSample, from, round });
    discarded += r.discarded;
    plan[pkg] = r.plan;
    Object.assign(mutants, r.mutants);
    entries.push(...r.kept);
    if (r.kept.length) perPkg[pkg] = { pass1: r.ask, entries: r.kept };
  }
  const field = {};
  if (entries.length) field.resumed = entries.length;
  if (discarded) field.discarded = discarded;
  return { doc: header(plan, mutants, entries), perPkg, field };
}

function writeProgress(root, doc) {
  const file = progressFile(root);
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(doc));
    renameSync(tmp, file);
  } catch {
    /* the reporter says so (progress write failed) when it cannot write either */
  }
}

// AC-8: the sha256 of each file (null when it is absent), by package-relative path.
function treeHashes(dir, rels) {
  const out = new Map();
  for (const rel of rels) {
    try {
      out.set(rel, createHash("sha256").update(readFileSync(join(dir, rel))).digest("hex"));
    } catch {
      out.set(rel, null);
    }
  }
  return out;
}

// AC-9: a pass 2 or 3 run that dies of memory is re-run by halves of its mutated files, like
// runPackage; a single file out of memory is `memoryExit` (the caller ends with exit 76, which
// resumes). The halves' reports are merged into one.
async function passInHalves(root, pkg, ranges, tests, slot, label, opts) {
  const r = await strykerOnce(root, pkg, ranges, tests, [], slot, label, opts);
  if (!r.outOfMemory) return r;
  const files = [...new Set(ranges.map(rangeFile))];
  if (files.length < 2) return { ...r, memoryExit: `${pkg}/${files[0]}` };
  const parts = [];
  for (const half of splitInHalves(files)) {
    const own = new Set(half);
    const sub = await passInHalves(root, pkg, ranges.filter((x) => own.has(rangeFile(x))), tests, slot, label, opts);
    if (sub.error) return sub;
    parts.push(sub.parsed);
  }
  return { parsed: mergeChunkReports(parts) };
}

// Runs inside a heavy slot (`slot.run`): contained, and killed with the slot.
// The phantom retry runs in the same slot, right after the first run. Static
// mutants take up to 3 passes: pass 1 with ignoreStatic (everything else final),
// pass 2 the statics against their own guards, pass 3 the survivors against the
// full guard (`tests`) when the own guards were strictly fewer.
// AC-12: `resume` = { pass1, entries } — the progress entries this run reuses and the ranges pass 1 still
// owes (null: the whole window; []: none, pass 1 is judged already).
async function runStryker(root, pkg, ranges, tests, slot, byFileOf = () => ({}), resume = null) {
  const dir = join(root, pkg);
  const report = join(dir, REPORT);
  const retryReport = join(dir, RETRY_REPORT);
  // A retry report left by an earlier run must never be read as this run's.
  rmSync(retryReport, { force: true });
  // AC-8: the tree as pass 1 starts (Stryker puts the source back before it ends).
  const hashed = treeHashes(dir, [...new Set([...ranges.map(rangeFile), ...tests])]);
  const reused = resume?.entries ?? [];
  const windowFiles = [...new Set(ranges.map(rangeFile))];
  const owed = resume && resume.pass1 !== null ? resume.pass1 : ranges;
  const first =
    resume && !owed.length
      ? { parsed: emptyReport(), raw: JSON.stringify(emptyReport()) }
      : await strykerOnce(root, pkg, owed, tests, [], slot, "", { pass: 1, ignore: true, also: windowFiles, count: true });
  if (first.error) return { error: first.error, ...(first.outOfMemory ? { outOfMemory: true } : {}) };
  let parsed = first.parsed;
  const retries = [];
  // A static restricted to pass 2 is judged there, never retried as a phantom of pass 1.
  const view = withoutMutants(parsed, isRestrictedStatic);
  const initial = phantomSurvivors(view, pkg, dir);
  if (initial.length) {
    // Exactly one retry, never a loop: what is still a phantom after it is
    // a mechanical failure.
    const mutate = phantomRanges(view, dir);
    // An empty `--mutate` would let Stryker fall back to its default (the
    // whole package): no range inside the package is a failed retry.
    const again = mutate.length
      ? await strykerOnce(root, pkg, mutate, tests, ["--disableBail"], slot, "phantom retry", { pass: 1, ignore: true })
      : { error: { pkg, reason: "not run — no phantom range inside the package" } };
    const retry = { pkg, mutate };
    retries.push(retry);
    if (again.error) {
      // The first run's verdicts stand, phantoms included, and its report
      // goes back on disk.
      const lines = initial.map((s) => `${s.path}:${s.line}`);
      Object.assign(retry, { killed: [], survived: [], phantoms: lines, error: again.error.reason });
      rmSync(retryReport, { force: true });
      mkdirSync(join(dir, "reports", "mutation"), { recursive: true });
      writeFileSync(report, first.raw);
    } else {
      writeFileSync(retryReport, again.raw);
      const merged = mergePhantomRetry(view, again.parsed, dir);
      Object.assign(retry, retryBuckets(view, merged, pkg, dir));
      parsed = putBack(parsed, merged, isRestrictedStatic);
      writeFileSync(report, JSON.stringify(parsed));
    }
  }

  // The timing counts what this process ran; the verdicts put back from the progress file cost nothing now.
  const ran = parsed;
  if (reused.some((e) => e.pass === 1)) {
    parsed = mergeProgress({ report: parsed, progress: { entries: reused }, pass: 1, pkgDir: dir });
    mkdirSync(join(dir, "reports", "mutation"), { recursive: true });
    writeFileSync(report, JSON.stringify(parsed));
  }
  const hybridMarked = markHybrids(parsed, tests, dir);
  if (hybridMarked) {
    mkdirSync(join(dir, "reports", "mutation"), { recursive: true });
    writeFileSync(report, JSON.stringify(parsed));
  }
  let staticCount = null;
  // AC-3..AC-5, AC-8: the restricted statics.
  const hasStatic = Object.values(parsed?.files || {}).some((d) => (d.mutants || []).some(isRestrictedStatic));
  if (hasStatic) {
    const changed = () => {
      const now = treeHashes(dir, [...hashed.keys()]);
      return [...hashed].filter(([rel, h]) => now.get(rel) !== h).map(([rel]) => `${pkg}/${rel}`).sort();
    };
    const stop = (list) => {
      // The pass-1 report is what stays on disk; the progress file keeps every verdict already judged.
      mkdirSync(join(dir, "reports", "mutation"), { recursive: true });
      writeFileSync(report, JSON.stringify(parsed));
      return { error: { pkg, reason: `the tree changed mid-run: ${list.join(", ")}` }, retries };
    };
    const plan = staticPlan(parsed, dir, byFileOf(), tests);
    const passes = [];
    // AC-10: every pass of this process is timed apart — pass 1 now, pass 2 and 3 as they end.
    timingOf(pkg).reports.push(ran);
    const judgedIn = (pass, keys) => {
      const mine = new Set(keys);
      const by = new Map();
      for (const e of reused) if (e.pass === pass && mine.has(entryIdentity(e, dir))) by.set(entryIdentity(e, dir), e);
      return by;
    };
    for (const g of plan.groups) {
      const moved = changed();
      if (moved.length) return stop(moved);
      const label = "static pass 2";
      const group = [...new Set(g.ranges)];
      const done2 = judgedIn(2, g.keys);
      const todo2 = [...new Set(g.ranges.filter((_, i) => !done2.has(g.keys[i])))];
      let rep = emptyReport();
      if (todo2.length) {
        const r2 = await passInHalves(root, pkg, todo2, g.tests, slot, label, { pass: 2, also: windowFiles });
        if (r2.error) return { error: r2.error, retries, ...(r2.memoryExit ? { memoryExit: r2.memoryExit } : {}) };
        timingOf(pkg).reports.push(r2.parsed);
        rep = r2.parsed;
      }
      if (done2.size) rep = mergeProgress({ report: rep, progress: { entries: [...done2.values()] }, pass: 2, pkgDir: dir });
      // A phantom of pass 2 (bail artifact, no test ran) gets the phantom retry, without
      // ignoreStatic, before it is judged by pass 3 or stands as it is.
      {
        const mine = new Set(g.keys);
        const own = (file, m) => mine.has(mutantKey(relFile(file, dir), m));
        const scoped = structuredClone(rep);
        for (const [file, data] of Object.entries(scoped.files || {})) data.mutants = (data.mutants || []).filter((m) => own(file, m));
        // Only a group whose own guards are the full guard retries here; a narrow one owes pass 3, which judges it.
        const mutate = g.narrow ? [] : phantomRanges(scoped, dir);
        if (mutate.length) {
          const again = await strykerOnce(root, pkg, mutate, g.tests, ["--disableBail"], slot, "phantom retry", { pass: 2, also: windowFiles });
          const retry = { pkg, mutate };
          retries.push(retry);
          if (again.error) {
            const lines = phantomSurvivors(scoped, pkg, dir).map((s) => `${s.path}:${s.line}`);
            Object.assign(retry, { killed: [], survived: [], phantoms: lines, error: again.error.reason });
          } else {
            timingOf(pkg).reports.push(again.parsed);
            const merged = mergePhantomRetry(rep, again.parsed, dir);
            Object.assign(retry, retryBuckets(rep, merged, pkg, dir));
            rep = merged;
          }
        }
      }
      passes.push({ g, rep });
    }
    // Pass 3: what is still alive after its own guards, which were fewer than the full guard.
    const alive = [];
    const aliveKeys = [];
    for (const { g, rep } of passes) {
      if (!g.narrow) continue;
      const index = byIdentity(rep, dir);
      g.keys.forEach((key, i) => {
        const v = index.get(key);
        if (v && !KILLED.has(v.status) && v.status !== "Ignored") {
          alive.push(g.ranges[i]);
          aliveKeys.push(key);
        }
      });
    }
    let full = null;
    if (alive.length) {
      const done3 = judgedIn(3, aliveKeys);
      const todo3 = [...new Set(alive.filter((_, i) => !done3.has(aliveKeys[i])))];
      full = emptyReport();
      if (todo3.length) {
        const moved = changed();
        if (moved.length) return stop(moved);
        const r3 = await passInHalves(root, pkg, todo3, tests, slot, "static pass 3", { pass: 3, also: windowFiles });
        if (r3.error) return { error: r3.error, retries, ...(r3.memoryExit ? { memoryExit: r3.memoryExit } : {}) };
        full = r3.parsed;
        timingOf(pkg).reports.push(full);
      }
      if (done3.size) full = mergeProgress({ report: full, progress: { entries: [...done3.values()] }, pass: 3, pkgDir: dir });
    }
    const joined = mergeStaticPasses({ first: parsed, restricted: passes.map((p) => p.rep), full, pkgDir: dir });
    if (joined.missing.length) {
      return { error: { pkg, reason: `static mutant missing from the restricted run: ${joined.missing.map((l) => `${pkg}/${l}`).join(", ")}` }, retries };
    }
    parsed = joined.report;
    // AC-18: a static killed by pass 2 against guards fewer than the full guard has an incomplete `killedBy`.
    const partial = new Set();
    for (const { g, rep } of passes) {
      if (!g.narrow) continue;
      const index = byIdentity(rep, dir);
      for (const key of g.keys) if (KILLED.has(index.get(key)?.status)) partial.add(key);
    }
    for (const [file, data] of Object.entries(parsed.files || {})) {
      const rel = relFile(file, dir);
      for (const m of data.mutants || []) if (partial.has(mutantKey(rel, m)) && KILLED.has(m.status)) m.partialKilledBy = true;
    }
    // AC-6: how many statics were restricted, went to pass 3, and died there.
    const fullIndex = full ? byIdentity(full, dir) : new Map();
    staticCount = {
      restricted: plan.restricted.length,
      fullGuard: aliveKeys.length,
      killedInFullGuard: aliveKeys.filter((k) => KILLED.has(fullIndex.get(k)?.status)).length,
    };
    mkdirSync(join(dir, "reports", "mutation"), { recursive: true });
    writeFileSync(report, JSON.stringify(parsed));
  }

  // Phantoms fail the run mechanically, but the package's real survivors are
  // still reported beside the error.
  const phantoms = phantomSurvivors(parsed, pkg, dir);
  // Every mutant that was really judged, for the sample's score (AC-58).
  const tally = mutantsOf(parsed, pkg, dir, (m) => !isPhantom(m)).map((m) => ({ path: m.path, line: m.line, killed: KILLED.has(m.status) }));
  if (!hasStatic) timingOf(pkg).reports.push(ran);
  const result = { survivors: survivors(parsed, pkg, dir), phantoms, retries, tally, report: parsed, ...(staticCount?.restricted ? { static: staticCount } : {}) };
  if (phantoms.length) {
    const lines = [...new Set(phantoms.map((s) => `${s.path}:${s.line}`))];
    const failed = retries.find((r) => r.error);
    const why = failed
      ? `no test ran; the phantom retry (--disableBail) failed: ${failed.error}`
      : "no test ran, even on the phantom retry (--disableBail)";
    result.error = {
      pkg,
      reason: `stryker reported Survived with testsCompleted 0 (${why}): ${lines.join(", ")}`,
    };
  }
  return result;
}

// A change no test can kill a mutant of: every range is reported, unproven,
// without spending a Stryker run.
function noTestSurvivors(pkg, ranges) {
  return ranges.map((r) => {
    const cut = r.lastIndexOf(":");
    const [first, last] = r.slice(cut + 1).split("-").map(Number);
    return { path: `${pkg}/${r.slice(0, cut)}`, line: first, endLine: last ?? first, status: "NoTest", mutator: null, replacement: null };
  });
}

// fix stryker-split-chunks: one package's Stryker work, inside the `mutate`
// slot already held. The whole package runs first; only when that run dies of
// memory (isOutOfMemory) is it re-run in chunks of its mutated files — halves
// in code-point order, depth first, a chunk that overflows again halved again
// down to one file — each with the tests that guard its own files
// (testsByFile). The chunks' results are merged into one package result:
// `errors` and `retries` are lists, `split` is the output entry of a split
// package (null otherwise), and the package's REPORT is written once, at the
// end, with the `files` of every chunk that ran clean.
// gate-mutate-reuse-speedup AC-13: the limit a package remembers (the tests of
// the widest slice that ran clean after a memory overflow). A `previous` that is
// not an integer >= 1 counts as none; without an overflow (the whole package or
// a slice `out-of-memory`) or without an `ok` slice, it stays as it is.
const validLimit = (v) => (Number.isInteger(v) && v >= 1 ? v : null);
export function chunkMemory(previous, split) {
  const before = validLimit(previous);
  const chunks = Array.isArray(split?.chunks) ? split.chunks : [];
  const overflowed = split?.reason === "out-of-memory" || chunks.some((c) => c?.status === "out-of-memory");
  if (!overflowed) return before;
  const clean = chunks.filter((c) => c?.status === "ok" && validLimit(c.tests) !== null).map((c) => c.tests);
  if (!clean.length) return before;
  const widest = Math.max(...clean);
  return before === null ? widest : Math.min(before, widest);
}

// AC-15: `gate.mutateChunks[pkg]` of the item state in this worktree, read as a
// limit (anything unreadable is none).
function rememberedLimit(root, pkg) {
  const memory = readState(root)?.gate?.mutateChunks;
  return isPlain(memory) ? validLimit(memory[pkg]) : null;
}

// AC-15: as soon as a package ends — re-read the state, replace only this key of
// `gate.mutateChunks` (the other keys, and every other field of the state, as
// they are now). An item no longer active is never resurrected.
function rememberChunks(root, item, pkg, split) {
  const fresh = readState(root);
  if (!fresh || fresh.item !== item) return;
  const memory = isPlain(fresh.gate?.mutateChunks) ? fresh.gate.mutateChunks : {};
  const next = chunkMemory(memory[pkg], split);
  if (next === null || next === memory[pkg]) return;
  fresh.gate = { ...(fresh.gate || { round: 0, snapshots: [] }), mutateChunks: { ...memory, [pkg]: next } };
  writeState(root, fresh);
}

// gate-mutate-reuse-speedup AC-14: with a remembered `limit` and more guard tests
// (the union, testsByFile) than it allows, the package is divided BEFORE it runs
// (reason "remembered"), recursively, down to slices of at most `limit` tests or
// one mutated file.
async function runPackage({ root, pkg, ranges, tests, files, slot, limit = null, resume = null }) {
  const mutated = [...new Set(ranges.map(rangeFile))];
  let byFileCache = null;
  const byFileOf = () => (byFileCache ??= testsByFile(root, pkg, files, ranges));
  const unionOf = (chunk) => [...new Set(chunk.flatMap((f) => byFileOf()[f] ?? []))].sort();
  const upfront = limit !== null && mutated.length >= 2 && unionOf(mutated).length > limit;
  if (!upfront) {
    const whole = await runStryker(root, pkg, ranges, tests, slot, byFileOf, resume);
    if (!whole.outOfMemory) {
      const { error, retries, ...rest } = whole;
      return { ...rest, errors: error ? [error] : [], retries: retries ?? [], split: null };
    }
  }
  const single = (file) => ({ pkg, reason: `ran out of memory with a single mutated file: ${pkg}/${file}` });
  if (mutated.length < 2) return { survivors: [], phantoms: [], retries: [], tally: [], errors: [single(mutated[0])], report: null, split: null };
  const acc = { survivors: [], phantoms: [], retries: [], tally: [], errors: [], reports: [], chunks: [] };
  const runChunk = async (chunk) => {
    const own = new Set(chunk);
    const mine = ranges.filter((r) => own.has(rangeFile(r)));
    const chunkTests = unionOf(chunk);
    if (upfront && chunk.length > 1 && chunkTests.length > limit) {
      for (const half of splitInHalves(chunk)) await runChunk(half);
      return;
    }
    const entry = { files: chunk, tests: chunkTests.length, status: "ok" };
    acc.chunks.push(entry);
    // AC-4: an empty test list would make Stryker run every test or none.
    if (!chunkTests.length) {
      entry.status = "no-tests";
      acc.survivors.push(...noTestSurvivors(pkg, mine));
      return;
    }
    const inChunk = (e) => own.has(relFile(e.file, join(root, pkg)));
    const part = resume ? { pass1: resume.pass1 === null ? null : resume.pass1.filter((x) => own.has(rangeFile(x))), entries: resume.entries.filter(inChunk) } : null;
    const r = await runStryker(root, pkg, mine, chunkTests, slot, byFileOf, part);
    if (r.outOfMemory) {
      entry.status = "out-of-memory";
      if (chunk.length === 1) acc.errors.push(single(chunk[0]));
      else for (const half of splitInHalves(chunk)) await runChunk(half);
      return;
    }
    if (r.memoryExit) acc.memoryExit ??= r.memoryExit;
    acc.survivors.push(...(r.survivors ?? []));
    acc.phantoms.push(...(r.phantoms ?? []));
    acc.tally.push(...(r.tally ?? []));
    acc.retries.push(...(r.retries ?? []));
    if (r.static) {
      const n = acc.static ?? { restricted: 0, fullGuard: 0, killedInFullGuard: 0 };
      for (const k of Object.keys(n)) n[k] += r.static[k] ?? 0;
      acc.static = n;
    }
    if (r.error) {
      entry.status = "error";
      acc.errors.push(r.error);
    } else if (r.report) acc.reports.push(r.report);
  };
  for (const half of splitInHalves(mutated)) await runChunk(half);
  // AC-5: one report, the union of the clean chunks' `files` and tests (ids
  // renumbered, mergeChunkReports), every other field from the first of them.
  // No clean chunk: no report at all.
  const reportFile = join(root, pkg, REPORT);
  const report = mergeChunkReports(acc.reports);
  if (report) {
    mkdirSync(join(root, pkg, "reports", "mutation"), { recursive: true });
    writeFileSync(reportFile, JSON.stringify(report));
  } else rmSync(reportFile, { force: true });
  const { reports: _reports, chunks, ...merged } = acc;
  return { ...merged, report, split: { pkg, reason: upfront ? "remembered" : "out-of-memory", chunks } };
}

// One Stryker run over `ranges`: in-place guards, then the parsed report.
// `count`: this call's line-cap count goes into the `lineCap` output (the first run of pass 1 over a
// window or a chunk; a retry or a later pass re-instruments mutants already counted).
async function strykerOnce(root, pkg, ranges, tests, extraArgs, slot, label = "", { pass = 1, ignore = false, also = [], count = false } = {}) {
  const dir = join(root, pkg);
  const report = join(dir, REPORT);
  const backup = join(dir, BACKUP);
  const capFile = join(dir, LINE_CAP_FILE);
  // A report left by an earlier run must never be read as this run's — nor a count of the cap.
  rmSync(report, { force: true });
  rmSync(capFile, { force: true });
  // AC-57.h: an empty `--mutate` makes Stryker mutate the whole package.
  if (!ranges.length) return { error: { pkg, reason: "not run — the list of lines to mutate is empty" } };
  // `inPlace` runs mutate the real files; a run that dies mid-mutant leaves one
  // behind. Remember every target so it can be put back.
  // `also`: the other files of the window — a resume asks Stryker for a few mutants only, but a run that dies
  // leaves behind any file of the window, so the backup holds them all.
  const targets = [...new Set([...ranges.map(rangeFile), ...also])];
  const before = new Map(
    targets.filter((t) => existsSync(join(dir, t))).map((t) => [t, readFileSync(join(dir, t), "utf8")])
  );
  // Instrumented source means an earlier in-place run was never undone:
  // mutating it again would bake Stryker's switch into the "original".
  const dirty = [...before].filter(([, text]) => text.includes("stryMutAct_")).map(([t]) => `${pkg}/${t}`);
  if (dirty.length)
    return {
      error: { pkg, reason: `target still holds Stryker instrumentation (stryMutAct_): ${dirty.join(", ")}` },
    };
  mkdirSync(join(dir, ".stryker-tmp"), { recursive: true });
  writeFileSync(backup, JSON.stringify(Object.fromEntries(before)));
  const args = ["run", "--mutate", ranges.join(","), ...extraArgs];
  // Each package's stryker.config.mjs narrows its test run to GATE_MUTATE_TESTS
  // and its disableTypeChecks (`// @ts-nocheck`) to GATE_MUTATE_FILES — the
  // backed-up targets, never the whole package (fix heavy-step-queue AC-29).
  // premutate-server-fast AC-2: GATE_MUTATE_STATIC=ignore only on pass 1 (and its phantom
  // retry), GATE_MUTATE_PROGRESS on every pass — set on the child, never on this process.
  const progress = join(root, PROGRESS_FILE);
  mkdirSync(dirname(progress), { recursive: true });
  const opts = {
    cwd: dir,
    env: {
      ...strykerChildEnv(process.env, {
        GATE_MUTATE_TESTS: JSON.stringify(tests),
        GATE_MUTATE_FILES: JSON.stringify([...before.keys()]),
        GATE_MUTATE_PASS: String(pass),
      }),
      GATE_MUTATE_PROGRESS: progress,
      // Where the package's stryker.config.mjs loads stryker-gate-options.mjs from.
      ...engineEnv(),
      // One mutant per line on every pass (stryker-line-cap.mjs); only `off` in this process's env runs them all.
      GATE_MUTATE_PER_LINE: lineCapMode(process.env),
      ...(ignore ? { GATE_MUTATE_STATIC: "ignore" } : {}),
    },
  };
  const fake = process.env.GATE_STRYKER_CMD;
  const r = fake
    ? await slot.run(process.execPath, [fake, ...args], opts)
    : await slot.run(join(dir, "node_modules", ".bin", "stryker"), args, opts);
  // Stryker's own progress goes to stderr so stdout stays one JSON document.
  process.stderr.write(`--- stryker ${pkg}${label ? ` (${label})` : ""} ---\n${r.stdout || ""}${r.stderr || ""}`);
  timingOf(pkg).logs.push(`${r.stdout || ""}\n${r.stderr || ""}`);
  // premutate-server-fast AC-11: the reporter says a progress write failed through Stryker's log.
  for (const m of `${r.stdout || ""}\n${r.stderr || ""}`.matchAll(/progress write failed: ([A-Za-z0-9_]+)/g)) progressWriteFailures.add(m[1]);
  // Runner leftovers: the vitest runner writes stryker-setup-<n>.js into the
  // package when it runs in place, and a killed run never deletes them.
  for (const name of readdirSync(dir)) {
    if (/^stryker-setup-\d+\.js$/.test(name)) rmSync(join(dir, name), { force: true });
  }
  const capCount = readLineCapCount(capFile);
  rmSync(capFile, { force: true });
  const outOfMemory = isOutOfMemory(r);
  const restored = [];
  const edited = [];
  for (const [t, text] of before) {
    const file = join(dir, t);
    if (!existsSync(file) || readFileSync(file, "utf8") !== text) {
      // No Stryker instrumentation in what it left: someone edited the target during the run.
      if (existsSync(file) && !readFileSync(file, "utf8").includes("stryMutAct_")) edited.push(`${pkg}/${t}`);
      writeFileSync(file, text);
      restored.push(`${pkg}/${t}`);
    }
  }
  rmSync(backup, { force: true });
  // fix stryker-split-chunks AC-1, AC-9: a worker that died of memory never
  // undoes its in-place mutation — its targets were just put back, and the
  // out-of-memory verdict wins over "left mutated source behind".
  if (outOfMemory) return { error: { pkg, reason: `stryker ran out of memory (exited ${r.status ?? r.signal})` }, outOfMemory: true };
  if (restored.length)
    return {
      error: {
        pkg,
        reason: `stryker left mutated source behind — restored ${restored.join(", ")}${edited.length ? ` (the tree changed mid-run: ${edited.join(", ")})` : ""}`,
      },
    };
  if (r.status !== 0) return { error: { pkg, reason: `stryker exited ${r.status ?? r.signal}` } };
  if (!existsSync(report)) return { error: { pkg, reason: `no report at ${pkg}/${REPORT}` } };
  const raw = readFileSync(report, "utf8");
  try {
    const parsed = JSON.parse(raw);
    // The report says of itself that the cap cut it: what compares kill sets (the unique-kill signal,
    // the retire nominations) must not read a dropped mutant as "no test kills it alone".
    if (lineCapMode(process.env) === "on") writeFileSync(join(dir, LINE_CAP_MARK), '{"mode":"on"}\n');
    else rmSync(join(dir, LINE_CAP_MARK), { force: true });
    if (count) {
      if (!lineCapCounts.has(pkg)) lineCapCounts.set(pkg, new Map());
      lineCapCounts.get(pkg).set(ranges.join(","), capCount);
    }
    return { parsed, raw };
  } catch (e) {
    return { error: { pkg, reason: `unreadable report: ${e.message}` } };
  }
}

// What a git step of main returns once it printed its failure.
const GIT_FAILED = Symbol("git step failed");

// ------------------------------------------------ the carry of one run

// A package's report on disk: the parsed JSON and the sha256 of its bytes —
// both null when it is absent or not a report (no `files` object).
function readReport(file) {
  let bytes;
  try {
    bytes = readFileSync(file);
  } catch {
    return { report: null, hash: null };
  }
  try {
    const report = JSON.parse(bytes.toString("utf8"));
    if (isPlain(report) && isPlain(report.files)) return { report, hash: createHash("sha256").update(bytes).digest("hex") };
  } catch {
    /* not a report */
  }
  return { report: null, hash: null };
}

// The ranges of a report's mutants, package-relative: the not-dead ones (a
// mutant with no line is a bare file — its whole window file is remutated)
// and the dead ones.
function reportRanges(report, pkgDir) {
  const alive = [];
  const dead = [];
  for (const [file, data] of Object.entries(report?.files ?? {})) {
    const rel = relFile(file, pkgDir);
    for (const m of data?.mutants ?? []) {
      const s = m?.location?.start?.line;
      const e = m?.location?.end?.line;
      const span = Number.isInteger(s) && Number.isInteger(e) && s >= 1 && e >= s ? `${rel}:${s}-${e}` : null;
      if (!KILLED.has(m?.status)) alive.push(span ?? rel);
      else if (span) dead.push(span);
    }
  }
  return { alive, dead };
}

// Every `NoTest` entry of the record in one package, as a range.
function noTestRanges(result, pkg) {
  const out = [];
  for (const s of Array.isArray(result?.survivors) ? result.survivors : []) {
    if (!isPlain(s) || s.status !== "NoTest" || typeof s.path !== "string" || !s.path.startsWith(`${pkg}/`)) continue;
    const rel = s.path.slice(pkg.length + 1);
    const end = Number.isInteger(s.endLine) ? s.endLine : s.line;
    out.push(Number.isInteger(s.line) && s.line >= 1 && end >= s.line ? `${rel}:${s.line}-${end}` : rel);
  }
  return out;
}

// A record's survivors that can be repeated as they are (AC-8).
const repeatable = (list) =>
  Array.isArray(list) && list.every((s) => isPlain(s) && typeof s.path === "string" && (s.line === null || Number.isInteger(s.line)));

// AC-1 to AC-8: how one `--pending` run uses the previous premutate. `reason`
// is the full-run reason (null: incremental, from `baseTree`); per package
// with a guarding test: its window, the reset reason, the mark's history and
// the previous report (both null when reset or full), the base diff's hunk
// headers and what incrementalWindow made of them. `repeat` is AC-8: nothing
// outside docs/ changed and no package was reset — no Stryker at all.
function carryPlan({ root, state, registry, round, from, bases, tree, pkgs, plan, tests, hasAxis, mutateSample, previous = state.gate?.premutate ?? null, base = "premutate", strict = false }) {
  const rewinds = Array.isArray(state.rewinds) ? state.rewinds.length : 0;
  // The destination base counts only where the base rule can apply: a
  // photograph with a base of its own (gate-followups AC-12).
  const current = { round, from, rewinds, ...(bases.fromBase ? { toBase: bases.toBase } : {}) };
  let reason = fullRunReason(previous, current);
  // AC-7.j: a round run repeats the record's survivors, so a record with no list of them is unreadable.
  if (reason === null && strict && !Array.isArray(previous.result.survivors)) reason = "previous-unreadable";
  let changed = [];
  if (reason === null) {
    try {
      changed = diffLines(root, previous.tree, tree, { headers: true });
    } catch {
      // A pruned or unknown tree, or a passing git error: the full run still
      // proves the window, so this is never exit 2.
      reason = "unreadable-base";
    }
  }
  const packages = {};
  for (const pkg of pkgs.filter((p) => tests[p].length)) {
    const window = plan.packages[pkg];
    const risky = [...new Set(window.map((r) => splitRange(r).file))].filter((f) => hasAxis(`${pkg}/${f}`));
    const entry = { window, risky, reset: null, history: null, previous: null, headers: {}, iw: null, known: 0 };
    packages[pkg] = entry;
    if (reason !== null) continue;
    const dir = join(root, pkg);
    let mark = null;
    try {
      mark = readFileSync(join(dir, CARRY_FILE), "utf8");
    } catch {
      /* no mark */
    }
    const { report, hash } = readReport(join(dir, REPORT));
    const mine = changed.filter((f) => entryOf(f.path, registry)?.id === pkg);
    entry.reset = packageReset({ mark, reportHash: hash, baseTree: previous.tree, from, mutateSample, changed: mine, registry, strykerVersion: strykerVersion(root, pkg) });
    if (entry.reset) continue;
    const { mutated, leftOut } = JSON.parse(mark);
    entry.history = { mutated, leftOut };
    entry.previous = report;
    entry.headers = Object.fromEntries(mine.map((f) => [f.path.slice(pkg.length + 1), f.headers ?? []]));
    const { alive, dead } = reportRanges(report, dir);
    entry.iw = incrementalWindow({
      window,
      history: entry.history,
      survivors: [...alive, ...noTestRanges(previous.result, pkg)],
      killed: dead,
      headers: entry.headers,
      risky,
    });
    entry.known = [...lineHistory(rangeLines(window), entry.history, entry.headers).values()].filter(Boolean).length;
  }
  // AC-19: the repeat holds when every change is a doc that does not count as code (the
  // item doc never does); a doc that counts as code — or any doc, when `codeDocs` fails
  // closed — falls to the carry, where it is a modified test: survivors remutated, killed carried.
  let docOnly = false;
  if (reason === null) {
    const itemDoc = state.artifacts?.doc;
    const others = changed.map((f) => f.path).filter((p) => p !== itemDoc);
    docOnly = others.every((p) => p.startsWith("docs/"));
    if (docOnly && others.length) {
      const verdict = codeDocs({ root, paths: others, trees: [previous.tree, tree] });
      docOnly = !verdict.failClosed && verdict.code.length === 0;
    }
  }
  const repeat =
    reason === null &&
    docOnly &&
    Object.values(packages).every((p) => p.reset === null) &&
    repeatable(previous.result.survivors);
  return { reason, baseTree: reason === null ? previous.tree : null, base: strict ? base : null, packages, repeat, record: previous };
}

// The output field of a `--pending` run: `fullRun` or `incremental`.
function carryField(carry, mutate) {
  if (carry.reason !== null) return { fullRun: { reason: carry.reason } };
  let remutated = 0;
  let carried = 0;
  const reset = {};
  for (const [pkg, p] of Object.entries(carry.packages)) {
    remutated += rangeLines(mutate[pkg] ?? []).length;
    carried += carry.repeat ? p.known : (p.iw?.carried ?? 0);
    if (p.reset) reset[pkg] = p.reset;
  }
  return { incremental: { baseTree: carry.baseTree, ...(carry.base ? { base: carry.base } : {}), remutated, carried, ...(Object.keys(reset).length ? { reset } : {}) } };
}

// Survivors against the `## Equivalent mutants` of the item doc of now (AC-8
// reads the record's survivors through it again, never by their recorded class).
function classifySurvivors(all, { root, state, from, hasAxis, sourceOf, isGoPath }) {
  const listed = sectionTokens(readItemDoc(root, state), EQUIVALENT_SECTION);
  const listedFrom = sectionTokens(docAt(root, state, from), EQUIVALENT_SECTION);
  const key = (s) => `${s.path}:${s.line}`;

  // gate-convergence-v2 AC-6: arid survivors never count, in --pending too.
  const arid = all.filter(
    (s) =>
      s.line != null &&
      !isGoPath(s.path) &&
      (s.status === "NoTest"
        ? aridRange(sourceOf(s.path), s.line, s.endLine ?? s.line)
        : isAridLine(sourceOf(s.path), s.line, s.column ?? null))
  );
  // By identity, not `path:line`: a live survivor may share its line with an
  // arid one (round 2: `if (x) this.logger.warn('…')` hid the condition).
  const aridSet = new Set(arid);
  const candidates = all.filter((s) => !aridSet.has(s));

  const justified = candidates
    .filter((s) => listed.has(key(s)))
    .map((s) => ({
      ...s,
      justification: listed.get(key(s)).join(" | "),
      newThisRound: isNewJustification(listed.get(key(s)), listedFrom.get(key(s))),
    }));
  // pipeline-examples-autonomy AC-41: an unjustified survivor fails the run
  // only in a file with a risk axis, read per file from the content on disk.
  // Anywhere else it is a warning — in every round and in --pending. `NoTest`
  // is no mutant: a change no test guards fails the run wherever it sits.
  const loose = candidates.filter((s) => !listed.has(key(s)));
  const fails = (s) => s.status === "NoTest" || hasAxis(s.path);
  return { arid, justified, unjustified: loose.filter(fails), warnings: loose.filter((s) => !fails(s)) };
}

// AC-7: the key of the reuse — what the sample and the test scope were.
// `perLine`: the line cap of the run — only `off` (every mutant) changes the key, so the records and the
// progress of a capped run keep the key they always had.
export function configHashOf(mutateSample, testScope, perLine = "on") {
  return createHash("sha256")
    .update(JSON.stringify({ mutateSample, testScope: testScope ?? null, ...(perLine === "off" ? { perLine: "off" } : {}) }))
    .digest("hex");
}

// AC-7 (and AC-18): the premutate's tree `pre` holds on the round's tree `now`
// when they are equal or differ only in docs that are no code (`codeDocs`); the
// item doc is never code.
function treeHolds(root, state, pre, now) {
  if (pre === now) return true;
  if (typeof pre !== "string" || typeof now !== "string") return false;
  const d = spawnSync("git", ["-c", "core.quotePath=false", "diff", "--no-renames", "--name-only", "-z", pre, now], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (d.status !== 0) return false;
  const itemDoc = state?.artifacts?.doc;
  const changed = d.stdout.split("\0").filter((p) => p && p !== itemDoc);
  const docs = changed.filter((p) => p.startsWith("docs/"));
  if (docs.length !== changed.length) return false;
  if (!docs.length) return true;
  const r = codeDocs({ root, paths: docs, trees: [pre, now] });
  return !r.failClosed && r.code.length === 0;
}

// AC-7: whether the round run may hand back the premutate's proof — the key is
// exit 0 or 1, the same round of the window, rewinds and base, a list of
// survivors, the sample and scope (`configHash`), the Stryker version of every
// package of the record, a valid mark of the record's tree bound to the report
// of now for each of them, and a tree equal to the photograph or differing only
// in docs that are no code. Anything else falls to the carry.
function premutateReusable({ root, state, registry, premutate, current, to, from, mutateSample, configHash, guardedPkgs, goPkgs = [] }) {
  if (fullRunReason(premutate, current) !== null) return false;
  const r = premutate.result;
  if (!Array.isArray(r.survivors) || typeof r.configHash !== "string" || r.configHash !== configHash) return false;
  // Fix gate-mutate-repeat-skips-gremlins: a Go module's proof is its gremlins
  // verdict; a record without one (0.5.8 and before) proved nothing about Go.
  if (goPkgs.some((id) => !isPlain(r.gremlins?.[id]))) return false;
  // Fix go-full-run-coverage: and its per-file verdicts (`mutated`), which a
  // 0.5.9 record lacks — reused, its killed Go files would vanish again.
  if (goPkgs.length && !isPlain(r.mutated)) return false;
  // The map names every package with a guarding test (no map: a record from before
  // the versions were kept); a window no test guards has no Stryker run to match.
  const recorded = isPlain(r.strykerVersions) ? r.strykerVersions : {};
  if (guardedPkgs.some((p) => !Object.hasOwn(recorded, p))) return false;
  for (const [pkg, version] of Object.entries(recorded)) {
    const installed = strykerVersion(root, pkg);
    if (installed !== version) return false;
    let mark = null;
    try {
      mark = readFileSync(join(root, pkg, CARRY_FILE), "utf8");
    } catch {
      /* no mark */
    }
    const { hash } = readReport(join(root, pkg, REPORT));
    if (packageReset({ mark, reportHash: hash, baseTree: premutate.tree, from, mutateSample, changed: [], registry, strykerVersion: installed }) !== null) return false;
  }
  return treeHolds(root, state, premutate.tree, to);
}

// AC-10: the record a round run carries against — the finished run (exit 0 or 1)
// of this same round, else the premutate of the window (recorded one round
// earlier) — with the round its window counts as and the label of
// `incremental.base`.
function carryBase(gate, round) {
  const run = gate.roundMutate;
  if (isPlain(run) && run.round === round && (run.exit === 0 || run.exit === 1)) return { previous: run, windowRound: round, base: `round-${round}` };
  return { previous: gate.premutate ?? null, windowRound: round - 1, base: "premutate" };
}

// AC-11: the round run's record, written by re-reading the state and replacing
// only this key (an item no longer active is never resurrected).
function recordRound(root, item, record) {
  const fresh = readState(root);
  if (!fresh || fresh.item !== item) return;
  fresh.gate = { ...(fresh.gate || { round: 0, snapshots: [] }), roundMutate: record };
  writeState(root, fresh);
}

// What one package's window holds after this run (AC-9): the lines no run
// mutated (`leftOut`) — the previous ones still in the window and outside a
// risk axis, plus what this run's draw left out — and the others (`mutated`).
// Package-relative `file:line`, in window order; `population` are the window
// lines outside a risk axis.
function coverage(pkg, p, draw, hasAxis) {
  const windowLines = rangeLines(p.window);
  const out = new Set([...rangeLines(p.iw?.leftOut ?? []), ...(draw?.leftOut ?? [])]);
  const nonRisk = windowLines.filter((l) => !hasAxis(`${pkg}/${splitLine(l).file}`));
  return {
    population: nonRisk,
    leftOut: nonRisk.filter((l) => out.has(l)),
    mutated: windowLines.filter((l) => !out.has(l)),
  };
}

// SAMPLE_FILE for one package's coverage: `lines` = the mutated lines outside
// a risk axis (package-relative), `leftOut` repo-relative.
function coverageRecord(tree, pkg, cov) {
  const out = new Set(cov.leftOut);
  return {
    tree,
    pkg,
    population: cov.population.length,
    sampled: cov.population.length - cov.leftOut.length,
    lines: cov.population.filter((l) => !out.has(l)),
    leftOut: cov.leftOut.map((l) => `${pkg}/${l}`),
  };
}

// The mark, written last and atomically: a temp file renamed over it.
function writeMark(root, pkg, mark) {
  const file = join(root, pkg, CARRY_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(mark, null, 2) + "\n");
  renameSync(tmp, file);
}

// What a run does before it touches the tree. A run still alive in this
// worktree is rewriting source files under Stryker: refuse and touch nothing.
// With no live run, the leftovers of a run that died are dealt with: its backup
// restored (a restore or a forged backup is an error). Returns `{ errors, notes }`.
async function clearToRun(root, registry) {
  const live = liveRuns(root, registry);
  if (live.length) {
    const who = live.map((l) => `${l.pkg} (pid ${l.pid})`).join(", ");
    return { errors: [{ reason: `${LIVE_RUN} — ${who}: wait for it to finish; nothing was restored or mutated` }], notes: [] };
  }
  const notes = [];
  // AC-12: no run is live, so a copy of a base on disk is a dead run's: give it back first.
  giveBackBase(root, registry.map((e) => e.id));
  const { restored, stale, errors: forged } = restoreDeadRuns(root, registry);
  if (restored.length || forged.length) {
    const errors = [
      ...forged.map((reason) => ({ reason })),
      ...(restored.length ? [{ reason: `previous gate-mutate run died mid-Stryker — restored ${restored.join(", ")} from its backup` }] : []),
    ];
    return { errors, notes };
  }
  if (stale.length) notes.push(`stale backup discarded — ${stale.join(", ")} already clean, left as they are`);
  return { errors: [], notes };
}

// premutate-server-fast AC-15, R-4: one gate-mutate at a time per worktree. The lock file lives in the
// worktree's state dir (never shared between worktrees) and names the owner by pid, process start time,
// mode (`--pending` or `round <n>`, never the argv) and start. Read and write are one step under the
// mutex (withLockSync); the file is written to a temporary copy and renamed. An owner that is gone (or
// whose start time cannot be read: no /proc) and an unreadable file are taken over.
const WORLD_LOCK = "mutate-lock.json";
export function takeWorktreeLock(root, { pid = process.pid, pidStart = pidStartOf(process.pid), mode, now = new Date().toISOString() } = {}) {
  const dir = stateDir(root);
  const file = join(dir, WORLD_LOCK);
  const mutex = join(dir, "mutate-lock.mutex");
  return withLockSync(mutex, () => {
    const held = readJson(file);
    if (held && Number.isInteger(held.pid) && pidAlive(held.pid, held.pidStart)) {
      return { ok: false, holder: { pid: held.pid, mode: held.mode, since: held.since } };
    }
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ pid, pidStart, mode, since: now }));
    renameSync(tmp, file);
    const release = () =>
      withLockSync(mutex, () => {
        if (readJson(file)?.pid === pid) rmSync(file, { force: true });
      });
    return { ok: true, release };
  });
}

async function main(argv) {
  const root = findRoot(process.cwd());
  const state = readState(root);
  if (!state) {
    process.stderr.write("gate-mutate: no active item\n");
    return exitAfterFlush(1);
  }
  const out = (obj) => process.stdout.write(JSON.stringify(obj, null, 2) + "\n");
  const pending = argv.includes("--pending");
  const dryRun = argv.includes("--dry-run");
  const gate = state.gate || { round: 0, snapshots: [] };

  const notes = [];
  const registry = loadPackages(root).entries;
  // --dry-run is read-only: it never restores, deletes or writes anything.
  if (!dryRun) {
    // AC-15: before any restoration, Stryker or wait for the slot; released at every end of the process.
    const got = takeWorktreeLock(root, { mode: pending ? "--pending" : `round ${gate.round || 0}` });
    if (!got.ok) {
      const who = got.holder;
      out({ round: gate.round, errors: [{ reason: `${LIVE_RUN} — pid ${who.pid}, ${who.mode}, since ${who.since}: wait for it to finish; nothing was restored or mutated` }] });
      return exitAfterFlush(2);
    }
    process.on("exit", () => {
      try {
        got.release();
      } catch {
        /* the process is ending */
      }
    });
    const clear = await clearToRun(root, registry);
    if (clear.errors.length) {
      out({ round: gate.round, errors: clear.errors });
      return exitAfterFlush(2);
    }
    notes.push(...clear.notes);
  }

  // A git failure (an unreadable round photograph, a pruned tree object) is
  // mechanical: exit 2 with the reason, never Node's uncaught exit 1, which
  // means "unjustified survivor" to every caller (round 1 finding). gitStep
  // prints the reason and returns GIT_FAILED; the caller ends with exit 2.
  const gitStep = (fn) => {
    try {
      return fn();
    } catch (e) {
      out({ round: gate.round, ...(pending ? { pending: true } : {}), errors: [{ reason: `git: ${e.message}` }] });
      return GIT_FAILED;
    }
  };

  let round, from, to, tree;
  if (pending) {
    ({ round, from } = pendingBase(state, root));
    tree = gitStep(() => snapshotTree(root));
    if (tree === GIT_FAILED) return exitAfterFlush(2);
    to = tree;
  } else {
    ({ round, from, to } = mutationPair(state, forkPoint(root)));
  }
  // gate-followups AC-12: the bases of the window; in --pending the
  // destination's is the fork point of now, and the result records it.
  const bases = windowBases(state, { pending, round, now: pending ? forkBase(root) : null, head: pending ? headNow(root) : null });

  const pendingFields = pending ? { pending: true, from, tree, toBase: bases.toBase } : {};
  if (!from) return out({ round, note: "nothing to mutate — no round is open (or no fork point with development)", notes, phantomRetry: [], ...pendingFields });

  const goIds = new Set(registry.filter((e) => e.runner === "go").map((e) => e.id));
  const isGoPath = (p) => [...goIds].some((id) => p.startsWith(`${id}/`));
  // The risk axis of one file, read from the content on disk (AC-41). It
  // decides what may be sampled and whether a survivor fails the run.
  const readFile = fileReader(root);
  const risky = new Map();
  const hasAxis = (p) => {
    if (!risky.has(p)) risky.set(p, riskAxes([p], readFile, registry).length > 0);
    return risky.get(p);
  };
  const { mutateSample } = heavyConfig({ root });
  const sourceCache = new Map();
  const sourceOf = (p) => {
    if (!sourceCache.has(p)) {
      const abs = join(root, p);
      sourceCache.set(p, existsSync(abs) ? readFileSync(abs, "utf8") : "");
    }
    return sourceCache.get(p);
  };
  const rewinds = Array.isArray(state.rewinds) ? state.rewinds.length : 0;
  const perLine = lineCapMode(process.env);
  const configHash = configHashOf(mutateSample, state.testScope, perLine);
  // The record the round run may reuse or carry against (AC-7, AC-10), judged as
  // the window of the round before it, or of this round for an earlier run of it.
  let roundBase = null;
  if (!pending) {
    // Drift first: a reused proof of the photograph says nothing about a tree
    // that moved after `round start`.
    const drift = gitStep(() => driftReport(root, to));
    if (drift === GIT_FAILED) return exitAfterFlush(2);
    if (drift.paths.length) {
      const why = drift.failClosed ? ` — docs counted as code: ${drift.failClosed}` : "";
      out({ round, errors: [{ reason: `the tree changed after round start: ${drift.paths.join(", ")}${why}` }] });
      return exitAfterFlush(2);
    }
    roundBase = carryBase(gate, round);
  }

  // The base rule (gate-diff › windowFrom): a path the item had not changed at
  // `from` is compared from the new base — what only `development` brought is
  // neither mutated nor listed as notMutated. `from` stays the photograph.
  const heads = { fromHead: bases.fromHead, toHead: bases.toHead };
  const window = gitStep(() => mutationWindow(root, { from, to, bases, heads, goIds: [...goIds] }));
  if (window === GIT_FAILED) return exitAfterFlush(2);
  const { files, gitlinks } = window;
  const plan = planMutation(files, registry, { gitlink: gitlinks[[...goIds][0]] ?? undefined });
  const goPkgs = Object.keys(plan.packages).filter((p) => goIds.has(p));
  const pkgs = Object.keys(plan.packages).filter((p) => !goIds.has(p));

  const tests = Object.fromEntries(pkgs.map((p) => [p, guardingTests(root, p, files, plan.packages[p])]));
  const excluded = pkgs.flatMap((p) => excludedTests(root, p, files, plan.packages[p]));

  // feature mutate-only-what-changed: a `--pending` run carries what the previous
  // premutate of the same window proved (AC-1 to AC-8).
  // AC-7, AC-8: a premutate of exactly this round's window, exit 0 or 1, is the
  // same Stryker run — never pay it twice. Its survivors are classified again by
  // the doc of now; the exit follows.
  if (!pending && !dryRun) {
    const premutate = gate.premutate;
    const current = { round: round - 1, from, rewinds, ...(bases.fromBase ? { toBase: bases.toBase } : {}) };
    const guardedPkgs = pkgs.filter((p) => tests[p].length > 0);
    if (isPlain(premutate) && premutateReusable({ root, state, registry, premutate, current, to, from, mutateSample, configHash, guardedPkgs, goPkgs })) {
      const { pending: _p, tree: _t, from: _f, toBase: _tb, round: _r, reused: _ru, timing: _ti, ...rest } = premutate.result;
      const classes = classifySurvivors(rest.survivors, { root, state, from, hasAxis, sourceOf, isGoPath });
      out({ round, ...rest, ...classes, reused: "premutate" });
      return exitAfterFlush(classes.unjustified.length ? 1 : 0);
    }
  }

  // AC-10: the round run carries too, against the newest finished record of its
  // window (`roundBase`); a plain `--dry-run` only prints the whole plan.
  const carry = pending
    ? carryPlan({ root, state, registry, round, from, bases, tree: to, pkgs, plan, tests, hasAxis, mutateSample })
    : dryRun
      ? null
      : carryPlan({ root, state, registry, round: roundBase.windowRound, from, bases, tree: to, pkgs, plan, tests, hasAxis, mutateSample, previous: roundBase.previous, base: roundBase.base, strict: true });
  const guarded = (pkg) => tests[pkg].length > 0;

  // AC-57: what each package hands Stryker. A package no test guards is not
  // sampled: it never reaches Stryker, and every line of it is reported. An
  // incremental run draws from its `remutate` only, with the same seed — and
  // never draws out a previous survivor or a touched dead span (`keep`, R-3):
  // those go to Stryker whole, like a risk-axis file.
  const mutate = {};
  const drawn = {};
  for (const pkg of pkgs) {
    const c = carry?.packages[pkg];
    const base = !c ? plan.packages[pkg] : carry.repeat ? [] : c.iw ? c.iw.remutate : plan.packages[pkg];
    const keep = c?.iw && !carry.repeat ? new Set(rangeLines(c.iw.keep)) : new Set();
    const drawable = keep.size ? toSortedRanges(rangeLines(base).filter((l) => !keep.has(l))) : base;
    const p = guarded(pkg)
      ? samplePlan(drawable, { mutateSample, seed: `${to}:${pkg}`, hasAxis: (rel) => hasAxis(`${pkg}/${rel}`) })
      : { ranges: drawable, sampling: null };
    mutate[pkg] = keep.size ? toSortedRanges([...keep, ...rangeLines(p.ranges)]) : p.ranges;
    if (p.sampling) drawn[pkg] = p.sampling;
  }
  // `packages`: what this run hands Stryker — a package with nothing to
  // remutate is left out (AC-7).
  const handed = Object.fromEntries(Object.entries(mutate).filter(([pkg, r]) => !(carry && guarded(pkg) && !r.length)));
  for (const id of goPkgs) handed[id] = plan.packages[id];
  const shown = { packages: handed, notMutated: plan.notMutated };
  const mode = carry ? carryField(carry, mutate) : {};

  if (dryRun) {
    const draws = Object.entries(drawn).map(([pkg, d]) => ({ pkg, population: d.population, sampled: d.sampled }));
    return out({ round, dryRun: true, ...shown, tests, excludedTests: excluded, ...(draws.length ? { sampling: draws } : {}), phantomRetry: [], ...pendingFields, ...mode });
  }
  if (pkgs.length === 0 && goPkgs.length === 0) {
    const note = plan.notMutated.length
      ? "no mutable lines — manual proof required for every notMutated path"
      : "nothing to mutate — the fix diff has no source";
    return out({ round, ...plan, note, notes, excludedTests: excluded, phantomRetry: [], ...pendingFields });
  }

  // AC-9: a mark only exists while it describes the report beside it. Before
  // any package of the window is worked, every mark of the window goes; the
  // ones of a clean run are written back last.
  // AC-12: while Stryker runs, the base found stays beside it, to be given back on a death.
  const baseKept = pkgs.some((p) => guarded(p) && mutate[p].length > 0) ? pkgs.filter(guarded) : [];
  // AC-12 (row j): the run is live from the moment its copies exist until they are
  // dropped or given back — also while it still waits for its slot. Every package of
  // `baseKept` is marked before a copy is taken and stays marked to the end of the
  // run, so a second run is refused by clearToRun instead of reading the copies as a
  // dead run's leftovers. A package another live run marked first refuses this run
  // before anything is copied or removed. A run that dies (75, 76, a kill) leaves
  // its marks to a dead pid: the next run removes them and gives the base back.
  const held = [];
  const unmarkHeld = () => {
    for (const pkg of held.splice(0)) unmarkRun(root, pkg);
  };
  try {
    for (const pkg of baseKept) {
      markRun(root, pkg);
      held.push(pkg);
    }
  } catch (e) {
    unmarkHeld();
    out({ round, ...shown, tests, errors: [{ reason: e.message }], notes, ...pendingFields, ...mode });
    return exitAfterFlush(2);
  }
  keepBase(root, baseKept);
  if (carry) for (const pkg of pkgs) rmSync(join(root, pkg, CARRY_FILE), { force: true });
  const covered = {};
  for (const pkg of carry ? pkgs.filter(guarded) : []) covered[pkg] = coverage(pkg, carry.packages[pkg], drawn[pkg], hasAxis);
  // What SAMPLE_FILE holds before Stryker runs: the draw of a run that dies
  // still says which lines it was mutating.
  const sampleBefore = (pkg) =>
    covered[pkg] ? (covered[pkg].leftOut.length ? coverageRecord(to, pkg, covered[pkg]) : null) : drawn[pkg] ? sampleRecord(to, pkg, drawn[pkg]) : null;
  const freshSide = (pkg) => {
    // A draw recorded for an older report never outlives it.
    rmSync(join(root, pkg, SAMPLE_FILE), { force: true });
    const before = sampleBefore(pkg);
    if (before) writeBeside(root, pkg, SAMPLE_FILE, before);
  };

  // fix heavy-step-queue AC-27: one `mutate` slot from the first Stryker to the
  // last, and only when a Stryker will run. Under the mechanic the slot is the
  // mechanic's own (HEAVY_SLOT_ID of an ancestor): reentrant, no new entry.
  // Preempted by a hotfix, withHeavySlot never returns nor throws here: it
  // restores the tree (restoreAfterPreempt) and exits 75 itself.
  const runs = {};
  const strykerPkgs = pkgs.filter((p) => guarded(p) && mutate[p].length > 0);
  // fix stryker-split-chunks AC-8: `split` only when a package was split, one
  // entry per package, in package order.
  const splitField = () => {
    const split = strykerPkgs.map((p) => runs[p]?.split).filter(Boolean);
    return split.length ? { split } : {};
  };
  for (const pkg of carry ? pkgs.filter((p) => guarded(p) && !strykerPkgs.includes(p)) : []) freshSide(pkg);
  // AC-12 to AC-14: the progress file is written (header, plan, the entries kept) before Stryker runs, and what
  // it already judged for this same window is not judged again.
  let resumed = { doc: null, perPkg: {}, field: {} };
  if (strykerPkgs.length) {
    const current = {
      root,
      item: state.item,
      window: { round, from, rewinds, toBase: bases.toBase ?? null, mode: pending ? "--pending" : `round ${round}` },
      tree: to,
      configHash,
      strykerVersions: Object.fromEntries(strykerPkgs.map((p) => [p, strykerVersion(root, p)])),
    };
    resumed = planResume({ root, current, pkgs: strykerPkgs, windows: mutate, registry, mutateSample, from, round });
    writeProgress(root, resumed.doc);
  }
  if (strykerPkgs.length) {
    try {
      await withHeavySlot(
        "mutate",
        async (slot) => {
          // Each package of strykerPkgs is in `baseKept`, marked above (AC-12.j).
          for (const pkg of strykerPkgs) {
            // Outside --pending the report is rewritten too: its mark goes.
            if (!carry) rmSync(join(root, pkg, CARRY_FILE), { force: true });
            freshSide(pkg);
            runs[pkg] = await runPackage({ root, pkg, ranges: mutate[pkg], tests: tests[pkg], files, slot, limit: rememberedLimit(root, pkg), resume: resumed.perPkg[pkg] ?? null });
            rememberChunks(root, state.item, pkg, runs[pkg].split);
            // AC-9: a single file out of memory in pass 2 or 3 stops here, exit 76 (the progress stays).
            if (runs[pkg].memoryExit) break;
          }
        },
        { root }
      );
    } catch (e) {
      giveBackBase(root, baseKept);
      unmarkHeld();
      progressNotes(notes);
      out({ round, ...shown, tests, errors: [{ reason: e.message }], notes, ...splitField(), ...pendingFields, ...mode });
      return exitAfterFlush(2);
    }
  }

  const memoryExit = Object.values(runs).find((r) => r?.memoryExit)?.memoryExit;
  if (memoryExit) {
    giveBackBase(root, baseKept);
    unmarkHeld();
    process.stderr.write(`gate-mutate: ran out of memory with a single mutated file: ${memoryExit} — run it again\n`);
    return exitAfterFlush(76);
  }
  const all = [];
  const errors = [];
  // Per Go module, what gremlins judged: the proof a later run may reuse.
  const gremlins = {};
  // Per Go file, its gremlins verdicts (fix go-full-run-coverage): a file whose
  // mutants all died is named here — before, it was in no list of the output.
  const mutated = {};
  // AC-10/AC-11: the Go modules run gremlins; a planned file with no mutant in
  // the report is `no-mutants`, a mutant that did not run `not-run`. Always,
  // also on a repeat or a carried run: no record keeps gremlins' killed and
  // not-run verdicts, so there is nothing about Go to carry (fix
  // gate-mutate-repeat-skips-gremlins).
  for (const id of goPkgs) {
    if (!gitlinks[id]) {
      errors.push({ pkg: id, reason: "base gitlink missing" });
      continue;
    }
    const g = runGremlins(root, id, plan.commands[id]);
    if (g.error) {
      errors.push({ pkg: id, reason: g.error });
      continue;
    }
    // An empty run is never proof: a changed line gremlins skipped was never
    // mutated (its --diff ranges missed it: go-run gives it a diff of no
    // context for that); mutants on changed lines with no verdict at all mean
    // nothing was judged.
    const changed = inRanges(id, plan.packages[id]);
    const skippedChanged = g.skipped.filter(changed).length;
    if (skippedChanged) {
      errors.push({ pkg: id, reason: `gremlins skipped ${skippedChanged} changed line${skippedChanged === 1 ? "" : "s"} as outside its --diff` });
      continue;
    }
    if (g.survivors.length + g.killed.length === 0 && g.notRun.some(changed)) {
      errors.push({ pkg: id, reason: "gremlins judged no changed line" });
      continue;
    }
    // A planned file with no verdict is `no-mutants` only with proof
    // (fix go-full-run-coverage D, fix gate-mutate-go-no-mutable-sites):
    // - the report lists the file: its mutants are all off the changed lines;
    // - gremlins-sites, run on the same tree in the same container, found no
    //   token in it that gremlins mutates: gremlins has nothing to report of
    //   it (struct fields, config parsing, route wiring), whether or not the
    //   report names its package — an empty report included.
    // A file with mutable tokens the report never names was not run on, and
    // a file gremlins-sites could not parse or never saw is no proof: errors.
    const seenFiles = new Set([...g.survivors, ...g.killed, ...g.notRun].map((m) => m.path));
    const reported = new Set(g.reported);
    const plannedFiles = [...new Set(plan.packages[id].map((r) => `${id}/${r.slice(0, r.lastIndexOf(":"))}`))];
    const unparsed = [];
    const unscanned = [];
    const unreached = [];
    for (const p of plannedFiles) {
      if (seenFiles.has(p) || reported.has(p)) continue;
      const site = g.sites.get(p);
      if (!site) unscanned.push(p);
      else if (site.error) unparsed.push(`${p} (${site.error})`);
      else if (site.sites.length) unreached.push(p);
    }
    if (unparsed.length || unscanned.length) {
      const why = [unparsed.length ? `gremlins-sites could not parse ${unparsed.join(", ")}` : "", unscanned.length ? `gremlins-sites never saw ${unscanned.join(", ")}` : ""];
      errors.push({ pkg: id, reason: why.filter(Boolean).join("; ") });
      continue;
    }
    if (unreached.length) {
      errors.push({ pkg: id, reason: `gremlins reported nothing of ${unreached.join(", ")}: it never ran on ${unreached.length === 1 ? "its" : "their"} changed lines`, unreached });
      continue;
    }
    all.push(...g.survivors);
    const countOf = (list, path) => list.filter((m) => m.path === path).length;
    let noMutants = 0;
    for (const path of plannedFiles) {
      if (seenFiles.has(path)) {
        mutated[path] = { killed: countOf(g.killed, path), survived: countOf(g.survivors, path), notRun: countOf(g.notRun, path) };
        continue;
      }
      plan.notMutated.push({ path, reason: "no-mutants" });
      noMutants++;
    }
    for (const m of g.notRun) plan.notMutated.push({ path: `${m.path}:${m.line}`, reason: `not-run (${m.status})` });
    gremlins[id] = { killed: g.killed.length, survived: g.survivors.length, notRun: g.notRun.length, noMutants };
  }
  const phantoms = [];
  const phantomRetry = [];
  // AC-6: the restricted statics of each package (no field at exit 2 or without any).
  const staticByPkg = {};
  // AC-8: nothing outside docs/ changed — the record's Stryker survivors stand
  // as they are, classified again against the doc of now. Its Go survivors do
  // not: gremlins judged the Go lines again above.
  if (carry?.repeat) all.push(...carry.record.result.survivors.filter((s) => !isGoPath(s.path)));
  for (const pkg of carry?.repeat ? [] : pkgs) {
    if (tests[pkg].length === 0) {
      // No test can kill a mutant here: every fix line is unproven. Say so
      // without spending a Stryker run.
      all.push(...noTestSurvivors(pkg, mutate[pkg]));
      continue;
    }
    const r = runs[pkg];
    // Nothing to remutate: every verdict of the package was carried.
    if (!r) continue;
    errors.push(...r.errors);
    if (r.static?.restricted) staticByPkg[pkg] = r.static;
    all.push(...(r.survivors ?? []));
    phantoms.push(...(r.phantoms ?? []));
    phantomRetry.push(...r.retries);
  }
  const { arid, justified, unjustified, warnings } = classifySurvivors(all, { root, state, from, hasAxis, sourceOf, isGoPath });

  // AC-58: the score of each draw, over the sample's mutants only, and the
  // total its live mutants stand for. A draw that produced no mutant says
  // nothing: no entry.
  const sampling = [];
  const aliveIn = (pkg) => warnings.filter((w) => w.path.startsWith(`${pkg}/`)).length;
  for (const [pkg, d] of carry ? [] : Object.entries(drawn)) {
    const mine = (runs[pkg]?.tally ?? []).filter((m) => !hasAxis(m.path));
    if (!mine.length) continue;
    const dead = mine.filter((m) => m.killed).length;
    const stats = { mutants: mine.length, killed: dead, score: sampleScore(dead, mine.length), margin: sampleMargin(dead, mine.length) };
    writeBeside(root, pkg, SAMPLE_FILE, { ...sampleRecord(to, pkg, d), ...stats });
    const alive = aliveIn(pkg);
    sampling.push({ pkg, population: d.population, sampled: d.sampled, ...stats, estimated: d.sampled > 0 ? Math.round((alive * d.population) / d.sampled) : null });
  }

  // AC-5, AC-6, AC-9 — per package with a guarding test: the report on disk
  // is the merged one (the page reads it), the sample is scored over it, and
  // the mark is written last.
  for (const pkg of carry ? pkgs.filter(guarded) : []) {
    const p = carry.packages[pkg];
    const r = runs[pkg];
    if (r && !r.report) continue; // Stryker failed: no report to score or carry
    const dir = join(root, pkg);
    let final = r?.report ?? null;
    if (carry.repeat) final = p.previous;
    else if (p.previous) {
      final = mergeCarriedReport({ previous: p.previous, current: final, headers: p.headers, window: p.window, pkgDir: dir });
      // The source of every file is the text of now (a carried file's was the old one).
      for (const [file, data] of Object.entries(final.files)) {
        const abs = join(dir, relFile(file, dir));
        if (isPlain(data) && existsSync(abs)) data.source = readFileSync(abs, "utf8");
      }
      mkdirSync(join(dir, "reports", "mutation"), { recursive: true });
      writeFileSync(join(dir, REPORT), JSON.stringify(final));
    }
    const counted = mutantsOf(final, pkg, dir, (m) => !isPhantom(m)).filter((m) => !hasAxis(m.path));
    const dead = counted.filter((m) => KILLED.has(m.status)).length;
    const cov = covered[pkg];
    const entry = carriedSampling({ pkg, population: cov.population.length, leftOut: cov.leftOut.length, mutants: counted.length, killed: dead, alive: aliveIn(pkg) });
    if (!entry) continue;
    const { mutants, killed, score, margin } = entry;
    writeBeside(root, pkg, SAMPLE_FILE, { ...coverageRecord(to, pkg, cov), mutants, killed, score, margin });
    sampling.push(entry);
  }

  // Fix go-full-run-coverage (A): every changed source is mutated — in
  // Stryker's plan, or with gremlins verdicts of its own — or in notMutated
  // with a reason. A source in neither fails the run loudly. A Go module that
  // already failed has its own error: its files are not counted twice.
  const failedGo = new Set(errors.map((e) => e.pkg).filter((p) => goIds.has(p)));
  const dirOf = (id) => registry.find((e) => e.id === id)?.dir ?? id;
  const lost = unaccountedSources(files, { stryker: Object.fromEntries(pkgs.map((p) => [p, plan.packages[p]])), mutated, notMutated: plan.notMutated, dirOf }).filter(
    (p) => ![...failedGo].some((id) => p.startsWith(`${dirOf(id)}/`)),
  );
  if (lost.length) errors.push({ reason: `changed source neither mutated nor in notMutated: ${lost.join(", ")}` });
  const exit = errors.length ? 2 : unjustified.length ? 1 : 0;
  // AC-12: a run that ends with exit 2 gives the base back; exit 0 or 1 drops the copies.
  if (exit === 2) giveBackBase(root, baseKept);
  else dropBase(root, baseKept);
  // AC-9: exit 2 leaves no mark; otherwise each one describes the report
  // beside it as it now is.
  for (const pkg of carry && exit !== 2 ? pkgs.filter(guarded) : []) {
    const { hash } = readReport(join(root, pkg, REPORT));
    if (!hash) continue;
    const cov = covered[pkg];
    writeMark(root, pkg, {
      tree: to,
      from,
      round,
      mutateSample,
      mutated: toSortedRanges(cov.mutated),
      leftOut: toSortedRanges(cov.leftOut),
      report: hash,
      strykerVersion: strykerVersion(root, pkg),
      ...(perLine === "off" ? { perLine } : {}),
    });
  }

  // AC-3: the Stryker version of every package handed to Stryker or carried
  // (none after exit 2, which records nothing). AC-5: where the time went
  // (R-3: it only adds a key).
  const versioned = exit === 2 ? [] : pkgs.filter((p) => guarded(p) && (carry || runs[p]));
  const strykerVersions = versioned.length ? { strykerVersions: Object.fromEntries(versioned.map((p) => [p, strykerVersion(root, p)])) } : {};
  const timed = {};
  for (const pkg of pkgs.filter((p) => guarded(p) && (carry || runs[p]))) {
    const t = mutationTiming(timingOf(pkg));
    if (t) timed[pkg] = t;
  }

  progressNotes(notes);
  const result = { round, ...shown, tests, excludedTests: excluded, survivors: all, ...(Object.keys(gremlins).length ? { gremlins } : {}), ...(Object.keys(mutated).length ? { mutated } : {}), justified, unjustified, arid, warnings, sampling, phantoms, phantomRetry, errors, ...splitField(), notes, ...pendingFields, ...mode, ...strykerVersions, timing: timed, ...(exit !== 2 && Object.keys(staticByPkg).length ? { static: staticByPkg } : {}), ...(Object.keys(resumed.field).length ? { progress: resumed.field } : {}), configHash, lineCap: lineCapField(perLine) };
  // AC-11: a round run that ended with exit 0 or 1 and ran or carried Stryker is
  // the base of the next one — recorded before the output goes out.
  if (!pending && exit !== 2 && versioned.length) {
    recordRound(root, state.item, { round, tree: to, exit, rewinds, strykerVersions: strykerVersions.strykerVersions, configHash, result: { ...result, from, toBase: bases.toBase ?? null } });
  }
  // AC-12.j: the copies are gone and the marks and the record written — the run ends.
  unmarkHeld();
  // AC-12: a run that ends with exit 0 or 1 has everything in mutation.json and the mark — the progress file goes last,
  // after the shadows a killed reporter left beside it (nothing reads them).
  if (exit !== 2 && strykerPkgs.length) {
    for (const shadow of progressShadows(progressFile(root))) tryStep(() => rmSync(shadow, { force: true }));
    rmSync(progressFile(root), { force: true });
  }
  out(result);
  return exitAfterFlush(exit);
}

import { runAsMain } from './run-as-main.mjs';
const mainArgv1 = process.argv[1];
const mainUrl = import.meta.url;
if (runAsMain(mainArgv1, mainUrl)) {
  main(process.argv.slice(2)).catch((e) => {
    process.stdout.write(JSON.stringify({ errors: [{ reason: `gate-mutate: ${e.message}` }] }, null, 2) + "\n");
    return exitAfterFlush(2);
  });
}
