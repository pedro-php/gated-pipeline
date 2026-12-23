#!/usr/bin/env node
// Gate statistics (feature pipeline-pl-1-33, PL-22). A lens earns its place by
// the findings that reproduce as a failing test (CONFIRMED). This reads the
// `Gate rounds` tables of the item docs and reports, per lens, how many
// findings it raised and how many were confirmed. A lens that mostly produces
// refuted or unreproduced findings is noise — drop it or sharpen its checklist.
//
//   node .claude/hooks/gate-stats.mjs [doc ...]   (default: docs/features + docs/fixes)
//   node .claude/hooks/gate-stats.mjs --lens [--tier reduced|full]
//
// `--lens` (feature token-diet) measures each lens over a window of the last
// LENS_WINDOW items: how many of them ran it (the local ledger every
// `wf.mjs model <lens> <id>` appends to, `<git-common-dir>/gated-gate/
// lens-runs.jsonl`), what it raised, confirmed, and confirmed alone. That
// window is what `wf.mjs round start` folds `input-validation` and `contract`
// on, in the reduced tier only (foldLenses). The default output above does
// not change: a locked test pins how `lensStats` counts.

import {
  closeSync,
  existsSync,
  fchmodSync,
  fstatSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  writeSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findRoot, mainRoot, readState } from "./state.mjs";
import { exitAfterFlush } from "./exit-after-flush.mjs";
import { L, reEsc } from "./locale.mjs";

const ROUNDS = L("heading.gateRounds");
function rowsOf(doc) {
  return rowsFrom(doc, doc.indexOf(ROUNDS));
}

// The table under the `Gate rounds` HEADING — a prose mention before it
// (`see \`Gate rounds\`` on a result line) is not the table. A doc with
// no such heading falls back to the first mention, as `rowsOf` reads it.
const ROUNDS_HEADING = new RegExp(`^#{1,6}[ \\t]+${reEsc(ROUNDS)}[ \\t]*\\r?$`, "m");
function roundRows(doc) {
  const heading = ROUNDS_HEADING.exec(doc);
  return rowsFrom(doc, heading ? heading.index : doc.indexOf(ROUNDS));
}

// The six-column rows of the table that follows the line at `start`, up to
// the next heading of level 1–3.
function rowsFrom(doc, start) {
  if (start === -1) return [];
  const rows = [];
  for (const line of doc.slice(start).split("\n").slice(1)) {
    if (/^#{1,3}\s/.test(line)) break;
    if (!line.startsWith("|") || /^\|\s*-/.test(line) || ROUND_HEADER.test(line)) continue;
    const cells = line.split("|").slice(1, -1).map((c) => c.trim());
    if (cells.length < 6) continue;
    rows.push({ finding: cells[1], lens: cells[2], result: cells[5] });
  }
  return rows;
}

export function lensStats(docs) {
  const stats = {};
  for (const doc of docs) {
    for (const r of rowsOf(doc)) {
      const lens = r.lens.toLowerCase();
      if (!lens || lens.startsWith("<")) continue;
      stats[lens] ??= { total: 0, confirmed: 0, rate: 0 };
      stats[lens].total += 1;
      if (CONFIRMED_ANY.test(r.result)) stats[lens].confirmed += 1;
    }
  }
  for (const s of Object.values(stats)) s.rate = s.total ? s.confirmed / s.total : 0;
  return stats;
}

// ---------------------------------------------------------------- --lens

// The window: the last LENS_WINDOW items. A lens folds only with a full window
// in which it ran at least LENS_MIN_RUNS times.
export const LENS_WINDOW = 20;
export const LENS_MIN_RUNS = 10;
// The only lenses that may be folded, in the order `Folded:` lists them.
export const FOLDABLE_LENSES = Object.freeze(["input-validation", "contract"]);

// The judge lenses (gate-mechanic.mjs › lensesFor), the roles the ledger
// records (a lens, or the preflight judge), and who may have raised a finding
// in the `lens` column (also the mechanic).
const LENSES = Object.freeze(["tenancy-perms", "concurrency", "input-validation", "contract", "mobile-platform", "design-system", "depth", "spec-blind"]);
const LEDGER_LENSES = Object.freeze([...LENSES, "preflight"]);
const MECHANIC = L("rounds.mechanic");
const RAISERS = Object.freeze([...LEDGER_LENSES, MECHANIC]);
const LEDGER_KEYS = ["at", "lens", "round", "slug", "tier"];
const LEDGER_FILE = "lens-runs.jsonl";
const SLUG = /^[a-z0-9-]+$/;

// Who RAISED the finding of a `lens` cell — lens names in order of
// appearance, each once. Free text is the rule in the docs (150 labels), so
// only known names count: the text inside parentheses or angle brackets goes
// (a refuter, a count, a template placeholder), and so does every piece that
// starts with `refut`.
export function lensRaisers(cell) {
  let text = String(cell ?? "").toLowerCase();
  // Innermost first, so a nested pair goes whole.
  for (let prev = null; prev !== text; ) {
    prev = text;
    text = text.replace(/\([^()]*\)/g, " ").replace(/<[^<>]*>/g, " ");
  }
  const out = [];
  for (const raw of text.split(/[·+,→/;&]/)) {
    const piece = raw.trim();
    if (!piece || piece.startsWith("refut")) continue;
    const name = piece === L("rounds.mechanicAscii") ? MECHANIC : piece;
    if (RAISERS.includes(name) && !out.includes(name)) out.push(name);
  }
  return out;
}

// Whether a `result` cell says the finding was confirmed: `confirmed`, in
// any case, not negated right before it (`not`, `un`, with or without a
// hyphen). A cell with both a negated and a plain `confirmed` is
// confirmed — true is what keeps a lens from being folded.
export function isConfirmedResult(cell) {
  const text = String(cell ?? "").toLowerCase();
  for (const m of text.matchAll(CONFIRMED_WORD)) {
    const before = text.slice(0, m.index);
    if (!NEGATED.test(before)) return true;
  }
  return false;
}

const inside = (child, parent) => {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

function gitCommonDir(root) {
  const r = spawnSync("git", ["rev-parse", "--git-common-dir"], { cwd: root, encoding: "utf8" });
  const common = r.status === 0 ? r.stdout.trim() : "";
  return common ? resolve(root, common) : null;
}

// The ledger's directory: `GATE_STATS_DIR` when set — absolute, and outside
// the repository's trees (this worktree and the main checkout; the git
// directory itself is fine) —, else `<git-common-dir>/gated-gate`, shared by
// every worktree of the machine. `{ dir }` or `{ error }`.
export function ledgerDir(root) {
  const given = process.env.GATE_STATS_DIR;
  const common = gitCommonDir(root);
  if (given !== undefined && given !== "") {
    if (!isAbsolute(given)) return { error: `GATE_STATS_DIR must be an absolute path (got ${given})` };
    const abs = resolve(given);
    const inGitDir = common !== null && inside(abs, common);
    if (!inGitDir && (inside(abs, root) || inside(abs, mainRoot(root))))
      return { error: `GATE_STATS_DIR must be outside the repository tree (got ${abs})` };
    return { dir: abs };
  }
  if (!common) return { error: `no git common dir for ${root}` };
  return { dir: join(common, "gated-gate") };
}

// Append one run of `lens` to the ledger: exactly `{slug, round, lens, tier,
// at}` in ONE write, the file created 0600. A role that is not a lens (or the
// preflight) writes nothing. Never throws: `{ written }`, `{ skipped }` or
// `{ error }` — the caller only warns, the run goes on.
export function appendLensRun(root, { slug, round, lens, tier }) {
  if (!LEDGER_LENSES.includes(lens)) return { skipped: `${lens} is not a lens` };
  if (typeof slug !== "string" || !SLUG.test(slug)) return { error: `slug '${slug}' is not [a-z0-9-]` };
  const where = ledgerDir(root);
  if (where.error) return { error: where.error };
  const entry = {
    slug,
    round: Number.isInteger(round) && round >= 0 ? round : 0,
    lens,
    tier: typeof tier === "string" && tier ? tier : null,
    at: new Date().toISOString(),
  };
  const buf = Buffer.from(`${JSON.stringify(entry)}\n`);
  const file = join(where.dir, LEDGER_FILE);
  let fd = null;
  try {
    mkdirSync(where.dir, { recursive: true, mode: 0o700 });
    fd = openSync(file, "a", 0o600);
    const before = fstatSync(fd).size;
    const n = writeSync(fd, buf);
    if (n !== buf.length) {
      // Never a partial line: put the file back as it was.
      ftruncateSync(fd, before);
      return { error: `short write to ${file} (${n} of ${buf.length} bytes)` };
    }
    try {
      fchmodSync(fd, 0o600);
    } catch {
      /* not ours to change: the line is written */
    }
    return { written: file };
  } catch (e) {
    return { error: e?.message ?? String(e) };
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

// The ledger's lines: `null` when there is no file; else the readable entries
// in file order and the count of lines that are not (unparseable, keys other
// than the five, or a `lens` the ledger never writes — appendLensRun only
// records LEDGER_LENSES, so any other is a foreign line and blocks the fold).
function readLedger(dir) {
  let text;
  try {
    text = readFileSync(join(dir, LEDGER_FILE), "utf8");
  } catch (e) {
    if (e?.code === "ENOENT") return null;
    return { entries: [], errors: 1 };
  }
  const entries = [];
  let errors = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      errors += 1;
      continue;
    }
    const ok =
      o &&
      typeof o === "object" &&
      !Array.isArray(o) &&
      Object.keys(o).sort().join() === LEDGER_KEYS.join() &&
      typeof o.slug === "string" &&
      LEDGER_LENSES.includes(o.lens);
    if (ok) entries.push(o);
    else errors += 1;
  }
  return { entries, errors };
}

// The item docs of this tree by slug: `docs/{features,fixes,hotfixes}/
// AAAA-MM-DD-<slug>.md`, the most recent date when a slug has several.
function itemDocs(root) {
  const docs = new Map();
  for (const dir of ["features", "fixes", "hotfixes"]) {
    let names = [];
    try {
      names = readdirSync(join(root, "docs", dir));
    } catch {
      continue;
    }
    for (const name of names) {
      const m = /^(\d{4}-\d{2}-\d{2})-(.+)\.md$/.exec(name);
      if (!m) continue;
      const known = docs.get(m[2]);
      if (!known || m[1] > known.date) docs.set(m[2], { date: m[1], abs: join(root, "docs", dir, name) });
    }
  }
  return docs;
}

const readText = (abs) => {
  try {
    return readFileSync(abs, "utf8");
  } catch {
    return "";
  }
};

// The tier an item doc states (`Gate tier: full|reduced`), or null.
const TIER = new RegExp(`${L("label.gateTierRe")}:\\s*\\**\\s*(full|reduced)`, "i");
const docTier = (text) => TIER.exec(text)?.[1]?.toLowerCase() ?? null;

// The `--lens` JSON: `{ runsSource, tier, window, items, lenses,
// unattributedConfirmed, ledgerErrors }`. The window is the last LENS_WINDOW
// slugs by the position of their last ledger line, filtered before the cut:
// a doc in this tree, never the active item, and with `tier` only those whose
// last line has that tier. Without a ledger, `runs` is null and the window is
// the most recent docs with a `Gate rounds` table. Each finding (its
// `finding` text) counts once per item.
export function lensWindowStats(root, { tier = null, ledgerDir: dirOpt, activeSlug = null } = {}) {
  let dir = dirOpt;
  if (!dir) {
    const where = ledgerDir(root);
    if (where.error) throw new Error(where.error);
    dir = where.dir;
  }
  const docs = itemDocs(root);
  const ledger = readLedger(dir);
  const runsSource = ledger ? "ledger" : "none";
  const lensesOf = new Map();
  let items;
  if (ledger) {
    const last = new Map();
    ledger.entries.forEach((e, i) => {
      last.set(e.slug, { pos: i, tier: e.tier });
      if (!lensesOf.has(e.slug)) lensesOf.set(e.slug, new Set());
      lensesOf.get(e.slug).add(e.lens);
    });
    items = [...last]
      .sort((x, y) => y[1].pos - x[1].pos)
      .filter(([slug, l]) => slug !== activeSlug && docs.has(slug) && (!tier || l.tier === tier))
      .map(([slug]) => slug)
      .slice(0, LENS_WINDOW);
  } else {
    items = [...docs]
      .filter(([slug]) => slug !== activeSlug)
      .map(([slug, d]) => ({ slug, date: d.date, text: readText(d.abs) }))
      .filter((d) => d.text.includes(ROUNDS) && (!tier || docTier(d.text) === tier))
      .sort((x, y) => (x.date === y.date ? x.slug.localeCompare(y.slug) : x.date < y.date ? 1 : -1))
      .map((d) => d.slug)
      .slice(0, LENS_WINDOW);
  }

  // A Map, not an object: a lens name is data, and `__proto__` must never
  // reach a prototype.
  const counters = new Map();
  const entry = (lens) => {
    if (!counters.has(lens)) counters.set(lens, { runs: ledger ? 0 : null, found: 0, confirmed: 0, soloConfirmed: 0 });
    return counters.get(lens);
  };
  let unattributedConfirmed = 0;
  for (const slug of items) {
    if (ledger) for (const lens of lensesOf.get(slug) ?? []) entry(lens).runs += 1;
    // One finding per `finding` text: its raisers over every row, confirmed
    // when any row confirms it.
    const findings = new Map();
    for (const row of roundRows(readText(docs.get(slug).abs))) {
      const f = findings.get(row.finding) ?? { raisers: [], confirmed: false };
      for (const r of lensRaisers(row.lens)) if (!f.raisers.includes(r)) f.raisers.push(r);
      f.confirmed ||= isConfirmedResult(row.result);
      findings.set(row.finding, f);
    }
    for (const f of findings.values()) {
      if (f.confirmed && !f.raisers.length) unattributedConfirmed += 1;
      for (const lens of f.raisers) {
        const e = entry(lens);
        e.found += 1;
        if (f.confirmed) e.confirmed += 1;
        if (f.confirmed && f.raisers.length === 1) e.soloConfirmed += 1;
      }
    }
  }
  return {
    runsSource,
    tier,
    window: LENS_WINDOW,
    items,
    lenses: Object.fromEntries(counters),
    unattributedConfirmed,
    ledgerErrors: ledger ? ledger.errors : 0,
  };
}

// The fold decision (pure). A lens is folded — it does not run — only when
// every condition holds: not a hotfix, the reduced tier, no risk axis, a
// foldable lens, the preflight ran in this item, a ledger window of exactly
// LENS_WINDOW items with no unreadable line and no confirmed finding without
// a lens, and the lens ran at least LENS_MIN_RUNS times there with no finding
// confirmed by it alone. Anything else: it runs. `folded` follows
// FOLDABLE_LENSES; `run` keeps the order of `lenses`.
export function foldLenses({ type, tier, axes, lenses, stats, preflight } = {}) {
  const asked = Array.isArray(lenses) ? lenses : [];
  const windowOk =
    type !== "hotfix" &&
    tier === "reduced" &&
    Array.isArray(axes) &&
    axes.length === 0 &&
    preflight === "ran" &&
    stats?.runsSource === "ledger" &&
    Array.isArray(stats.items) &&
    stats.items.length === LENS_WINDOW &&
    stats.unattributedConfirmed === 0 &&
    stats.ledgerErrors === 0;
  const folds = (lens) => {
    if (!windowOk || !FOLDABLE_LENSES.includes(lens)) return false;
    const s = stats.lenses && Object.hasOwn(stats.lenses, lens) ? stats.lenses[lens] : null;
    return Boolean(s) && Number.isInteger(s.runs) && s.runs >= LENS_MIN_RUNS && s.soloConfirmed === 0;
  };
  const folded = FOLDABLE_LENSES.filter((lens) => asked.includes(lens) && folds(lens)).map((lens) => ({
    lens,
    runs: stats.lenses[lens].runs,
    soloConfirmed: stats.lenses[lens].soloConfirmed,
  }));
  return { run: asked.filter((lens) => !folded.some((f) => f.lens === lens)), folded };
}

// ---------------------------------------------------------------- CLI

const LENS_USAGE = "usage: gate-stats.mjs --lens [--tier reduced|full]";

import { runAsMain } from './run-as-main.mjs';

// The words of the `Gate rounds` table in the doc's language (the English
// `confirmed` is read in every locale: the template's own value is CONFIRMED).
const ROUND_HEADER = new RegExp(`\\|\\s*${L("column.round")}\\s*\\|`, "i");
const CONFIRMED_WORD = new RegExp(L("rounds.confirmedRe"), "g");
const CONFIRMED_ANY = new RegExp(`CONFIRMED|${L("rounds.confirmedRe")}`, "i");
const NEGATED = new RegExp(`(?:^|[^\\p{L}])(?:${L("rounds.negationRe")})[\\s-]*$`, "u");
const mainArgv1 = process.argv[1];
const mainUrl = import.meta.url;
if (runAsMain(mainArgv1, mainUrl)) {
  const root = findRoot(process.cwd());
  const argv = process.argv.slice(2);
  if (argv.includes("--lens")) {
    const rest = argv.filter((x) => x !== "--lens");
    let tier = null;
    let usage = false;
    if (rest.length) {
      if (rest.length === 2 && rest[0] === "--tier" && ["reduced", "full"].includes(rest[1])) tier = rest[1];
      else usage = true;
    }
    if (usage) {
      process.stderr.write(`gate-stats: ${LENS_USAGE}\n`);
      await exitAfterFlush(1);
    } else {
      const state = readState(root);
      const activeSlug = state && state.stage !== "done" ? (state.slug ?? state.item ?? null) : null;
      let stats = null;
      try {
        stats = lensWindowStats(root, { tier, activeSlug });
      } catch (e) {
        process.stderr.write(`gate-stats: ${e.message}\n`);
        await exitAfterFlush(1);
      }
      if (stats) process.stdout.write(JSON.stringify(stats, null, 2) + "\n");
    }
  } else {
    let files = argv;
    if (!files.length) {
      for (const d of ["docs/features", "docs/fixes"]) {
        const abs = join(root, d);
        if (existsSync(abs)) files.push(...readdirSync(abs).filter((f) => f.endsWith(".md")).map((f) => join(abs, f)));
      }
    }
    const stats = lensStats(files.map((f) => readFileSync(f, "utf8")));
    process.stdout.write(JSON.stringify(stats, null, 2) + "\n");
  }
}
