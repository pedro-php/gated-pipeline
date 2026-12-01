#!/usr/bin/env node
// test-dedupe — the redundant-test finder (feature dedupe-redundant-tests). A
// test leaves the suite only when every mutant it kills is also killed by a
// test that stays, of the same subject, with no protection holding it; a test
// that kills nothing leaves on the same terms. The proof is measured, batch by
// batch (one subject at a time), before and after the edits.
//
//   node .claude/hooks/test-dedupe.mjs measure <pkg> <subject>
//   node .claude/hooks/test-dedupe.mjs pick <pkg> <subject>
//   node .claude/hooks/test-dedupe.mjs verify <pkg> <subject> --evidence <json>
//   node .claude/hooks/test-dedupe.mjs ledger --evidence <json> --out <md>
//
// Exit 0 clean; 1 a problem of checkAfter/checkEvidence (verify records the
// batch reverted, ledger writes nothing); 2 wrong usage, a package or subject
// out of scope, unreadable JSON, or a Stryker or test runner that failed.
// `<subject>` is relative to the package (`src/agent/agent-session`).
//
// The flow of one batch (files under <pkg>/reports/mutation/dedupe/, never
// the gate's reports — R-1):
//   measure  coverage run of the subject's test files alone (which src/ files
//            they cover: the files to mutate, at most FILE_CAP), then Stryker
//            perTest + --disableBail through the heavy queue. Writes the
//            Stryker report at dedupeReportPath and the measurement beside it
//            (`<name>@measure.json`); the first measure of a package also
//            records its line count (`@baseline.json`), taken before any edit.
//            A batch over the cap or with no file to mutate is not analysed
//            (exit 0); a failed run is not analysed either (exit 2).
//   pick     protections + pickRedundant over the measurement; writes the plan
//            (`<name>@pick.json`). The analysis agents prune its `entries`
//            (veto) and add merges (action "merged", twins = the key of the
//            .each row that carries the case, deltaLines when known); one
//            test-owner per edited file then removes or merges.
//   verify   coverage run + Stryker again, checkAfter, and the entry checks of
//            checkEvidence. Records the batch in the evidence (reverted with
//            the reason on any problem: exit 1, the test-owners put the files
//            back) or, for a measure that was not analysed, a failed run or a
//            spent budget, the "não analisado" item (exit 0 / 2 / 2). A removal
//            the pick did not approve is a problem. The packages' line counts
//            are refreshed on every verify (a batch to be reverted counted as
//            already put back).
//   ledger   checkEvidence, then ledgerMarkdown into --out; an OKF frontmatter
//            already at the top of --out is kept.
//
// measure and verify hold the package's Stryker run mark (gate-mutate.mjs's):
// another live run there refuses them (exit 2, nothing measured or recorded),
// and what a dead one left instrumented is put back first. Every run has its
// line in the package's `@spent.json`, failed runs and batches left unanalysed
// included: written before the run waits for its heavy slot, with the minutes
// counted from the moment the slot is granted, closed at the end — or at exit,
// for a run preempted (75) or stopped by a signal. measure refuses a new batch
// (exit 2) once the tally of the three packages reaches the budget, and
// records it as the batch's spent-before. verify records its batch under the
// evidence's mutex (`<evidence>.lock`), re-reading the file there, so verifies
// of different packages sharing one evidence never drop each other's batch.

import { cli as gcli, cliShort as gcliShort, engineEnv } from "./plugin-root.mjs";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  BACKUP,
  liveRuns,
  markRun,
  maskCode,
  readsSourceAsText,
  restoreDeadRuns,
  unmarkRun,
} from "./gate-mutate.mjs";
import { riskAxes, fileReader } from "./risk-paths.mjs";
import { commandProgram, hookRegistry } from "./packages.mjs";
import { withHeavySlot, withLockSync } from "./heavy-slot.mjs";
import { findRoot } from "./state.mjs";
import { strykerChildEnv } from "./stryker-gate-options.mjs";
import { exitAfterFlush } from "./exit-after-flush.mjs";

import { engineProject } from "./plugin-root.mjs";
const HOOK_ROOT = engineProject();
const SEP = " › ";
const DEDUPE_DIR = "reports/mutation/dedupe";
const BASELINE = `${DEDUPE_DIR}/@baseline.json`;
// Every measure/verify run of the package, with its minutes — failed runs and
// batches left unanalysed included: the budget is machine time, and the
// evidence keeps minutes only on analysed batches.
const SPENT = `${DEDUPE_DIR}/@spent.json`;
// The user's limits (spec › Premissas): mutated files per batch, Stryker
// minutes for the whole run.
const FILE_CAP = 60;
const BUDGET_MINUTES = 1800;
// The marketing site is an app of the registry but outside this item.
const OUT_OF_SCOPE_APPS = new Set(["landing"]);

const byBytes = (a, b) => Buffer.compare(Buffer.from(String(a)), Buffer.from(String(b)));
const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const isNum = (x) => typeof x === "number" && Number.isFinite(x);
const isStrArr = (x) => Array.isArray(x) && x.every((s) => typeof s === "string");
const sortedUnique = (xs) => [...new Set(xs)].sort(byBytes);
const fileOfKey = (key) => (key.includes(SEP) ? key.slice(0, key.indexOf(SEP)) : key);
const nameOfKey = (key) => (key.includes(SEP) ? key.slice(key.indexOf(SEP) + SEP.length) : "");
const toPosix = (p) => p.split(sep).join("/");

// ------------------------------------------------------------------ scope

let registryCache = null;
const registry = () => (registryCache ??= hookRegistry());

// The three packages of the item: the apps of the registry but the landing.
function scopePackages() {
  return registry()
    .filter((e) => e.kind === "app" && !OUT_OF_SCOPE_APPS.has(e.id))
    .map((e) => e.id);
}

// The subject of a test file: directory + name up to the first dot.
export function subjectOf(file) {
  const i = file.lastIndexOf("/");
  return `${file.slice(0, i + 1)}${file.slice(i + 1).split(".")[0]}`;
}

// Whether a repo-relative file carries a risk axis (risk-paths.mjs), reading
// it from `root`; an unreadable file keeps only the axes of its path.
export function riskReader(root) {
  const read = fileReader(root);
  const cache = new Map();
  return (file) => {
    if (typeof file !== "string" || !file) return true;
    if (!cache.has(file)) cache.set(file, riskAxes([file], read, registry()).length > 0);
    return cache.get(file);
  };
}
let defaultRisk = null;
const isRiskDefault = (file) => (defaultRisk ??= riskReader(HOOK_ROOT))(file);

// The file of a mutant key (its first element); null when it is no key.
function mutantFile(key) {
  try {
    const v = JSON.parse(key);
    return Array.isArray(v) && typeof v[0] === "string" ? v[0] : null;
  } catch {
    return null;
  }
}

// One mutant's identity across runs — the key gate-mutate.mjs uses, with the
// repo-relative file first.
const mutantKey = (file, m) =>
  JSON.stringify([
    file,
    m.location?.start?.line ?? null,
    m.location?.start?.column ?? null,
    m.location?.end?.line ?? null,
    m.location?.end?.column ?? null,
    m.mutatorName ?? null,
    m.replacement ?? null,
  ]);

// ------------------------------------------------------------------ AC-1

const INVALID_REPORT = "relatório Stryker inválido";

// Every test of the report by id: { byId: Map(id → key), keys: key[] }.
function testIndex(report) {
  const byId = new Map();
  const keys = [];
  const seen = new Set();
  for (const [file, data] of Object.entries(report.testFiles)) {
    if (!isObj(data) || !Array.isArray(data.tests)) throw new Error(INVALID_REPORT);
    for (const t of data.tests) {
      if (!isObj(t) || t.id === undefined || t.id === null || typeof t.name !== "string") throw new Error(INVALID_REPORT);
      const id = String(t.id);
      if (byId.has(id)) throw new Error(`id de teste repetido: ${id}`);
      const key = `${file}${SEP}${t.name}`;
      if (seen.has(key)) throw new Error(`chave de teste repetida: ${key}`);
      byId.set(id, key);
      seen.add(key);
      keys.push(key);
    }
  }
  return { byId, keys };
}

// Every mutant of the report: { key, status, killedBy: key[], coveredBy: key[] }.
function reportMutants(report, byId) {
  const out = [];
  const resolveIds = (ids) => {
    if (ids === undefined || ids === null) return [];
    if (!Array.isArray(ids)) throw new Error(INVALID_REPORT);
    return [
      ...new Set(
        ids.map((id) => {
          const key = byId.get(String(id));
          if (!key) throw new Error(`id de teste desconhecido: ${id}`);
          return key;
        }),
      ),
    ];
  };
  for (const [file, data] of Object.entries(report.files)) {
    if (!isObj(data) || !Array.isArray(data.mutants)) throw new Error(INVALID_REPORT);
    for (const m of data.mutants) {
      if (!isObj(m)) throw new Error(INVALID_REPORT);
      out.push({ key: mutantKey(file, m), status: m.status, killedBy: resolveIds(m.killedBy), coveredBy: resolveIds(m.coveredBy) });
    }
  }
  return out;
}

const isUnattributed = (m) =>
  m.status === "Timeout" || m.status === "RuntimeError" || (m.status === "Killed" && m.killedBy.length === 0);

export function killSets(report) {
  if (!isObj(report) || !isObj(report.files) || !isObj(report.testFiles)) throw new Error(INVALID_REPORT);
  const { byId, keys } = testIndex(report);
  const kills = Object.fromEntries(keys.map((k) => [k, []]));
  const unattributed = new Set();
  for (const m of reportMutants(report, byId)) {
    if (m.status === "Killed" && m.killedBy.length) {
      for (const t of m.killedBy) if (!kills[t].includes(m.key)) kills[t].push(m.key);
    } else if (isUnattributed(m)) unattributed.add(m.key);
  }
  return { kills, unattributed: [...unattributed].sort(byBytes) };
}

// The tests that cover a mutant with no attribution. One whose report gives
// no coverage (a static mutant) is covered by every test of the batch.
export function coveringUnattributed(report) {
  const { byId, keys } = testIndex(report);
  const out = new Set();
  for (const m of reportMutants(report, byId)) {
    if (!isUnattributed(m)) continue;
    for (const t of m.coveredBy.length ? m.coveredBy : keys) out.add(t);
  }
  return [...out].sort(byBytes);
}

// ------------------------------------------------- AC-2..AC-6, AC-18

// Visit order: ascending |K(T)|, ties by key in descending bytes; the tests of
// `prefer` (retire-lane: the nominations) are visited first, in the same order
// among themselves. T leaves when every condition holds — kept tests of its
// subject cover K(T), the risk floor, every id of T still named in its file,
// not the last test of its file, not protected — and a decision is never taken
// back.
export function pickRedundant({ kills = {}, protectedTests = [], ids = {}, isRisk, prefer = [] } = {}) {
  const { removed, twins } = pickWithReasons({ kills, protectedTests, ids, isRisk, prefer });
  return { removed, twins };
}

// pickRedundant plus, for every visited test that stayed, the first condition
// that held it: { kind: "protected" | "last" | "ids" | "cover" | "risk", mutant? }
// (`cover`: the first mutant, in bytes, only T kills; `risk`: the first risky
// mutant, in bytes, left under its floor).
export function pickWithReasons({ kills = {}, protectedTests = [], ids = {}, isRisk, prefer = [] } = {}) {
  const risky = memo(isRisk ?? isRiskDefault);
  const keys = Object.keys(kills);
  const K = new Map(keys.map((k) => [k, new Set(Array.isArray(kills[k]) ? kills[k] : [])]));
  const prot = new Set((protectedTests ?? []).filter((k) => K.has(k)));
  const idsOf = (k) => (Array.isArray(ids?.[k]) ? ids[k] : []);
  const fileOf = new Map(keys.map((k) => [k, fileOfKey(k)]));
  const subjectOfKey = new Map(keys.map((k) => [k, subjectOf(fileOf.get(k))]));
  const killersBefore = new Map();
  for (const ms of K.values()) for (const m of ms) killersBefore.set(m, (killersBefore.get(m) ?? 0) + 1);
  const killersNow = new Map(killersBefore);
  const gone = new Set();
  const removed = [];
  const stayed = {};
  const preferred = new Set((prefer ?? []).filter((k) => K.has(k)));
  const order = (a, b) => K.get(a).size - K.get(b).size || byBytes(b, a);
  const visit = [...keys.filter((k) => preferred.has(k)).sort(order), ...keys.filter((k) => !preferred.has(k)).sort(order)];
  for (const t of visit) {
    if (prot.has(t)) {
      stayed[t] = { kind: "protected" };
      continue;
    }
    const others = keys.filter((u) => u !== t && !gone.has(u));
    const sameFile = others.filter((u) => fileOf.get(u) === fileOf.get(t));
    if (!sameFile.length) {
      stayed[t] = { kind: "last" };
      continue;
    }
    if (idsOf(t).some((id) => !sameFile.some((u) => idsOf(u).includes(id)))) {
      stayed[t] = { kind: "ids" };
      continue;
    }
    const cover = new Set(others.filter((u) => subjectOfKey.get(u) === subjectOfKey.get(t)).flatMap((u) => [...K.get(u)]));
    const mine = [...K.get(t)];
    const uncovered = mine.filter((m) => !cover.has(m)).sort(byBytes);
    if (uncovered.length) {
      stayed[t] = { kind: "cover", mutant: uncovered[0] };
      continue;
    }
    const lowered = mine.filter((m) => risky(mutantFile(m)) && killersNow.get(m) - 1 < Math.min(2, killersBefore.get(m))).sort(byBytes);
    if (lowered.length) {
      stayed[t] = { kind: "risk", mutant: lowered[0] };
      continue;
    }
    gone.add(t);
    removed.push(t);
    for (const m of mine) killersNow.set(m, killersNow.get(m) - 1);
  }
  const kept = keys.filter((k) => !gone.has(k));
  const twins = {};
  for (const t of removed) {
    const mine = K.get(t);
    twins[t] = kept
      .filter((u) => subjectOfKey.get(u) === subjectOfKey.get(t))
      .map((u) => [u, [...K.get(u)].filter((m) => mine.has(m)).length])
      .filter(([, n]) => n > 0)
      .sort((a, b) => b[1] - a[1] || byBytes(a[0], b[0]))
      .map(([u]) => u);
  }
  return { removed, twins, stayed };
}

function memo(fn) {
  const cache = new Map();
  return (x) => {
    if (!cache.has(x)) cache.set(x, Boolean(fn(x)));
    return cache.get(x);
  };
}

// ------------------------------------------------------------------ AC-7

const DB_SPEC = /\.db-spec\.ts$/;
const E2E_SPEC = /\.e2e-spec\.ts$/;

export function protectionReason(facts = {}) {
  const file = facts?.file;
  if (typeof file !== "string" || !file) throw new Error("arquivo de teste vazio");
  const [pkg, top] = file.split("/");
  if (!scopePackages().includes(pkg)) return "fora dos três pacotes";
  if (top !== "src" || E2E_SPEC.test(file)) return "fora de src/";
  if (DB_SPEC.test(file)) return "db-spec fora do Stryker";
  if (facts.readsSourceAsText) return "lê fonte como texto";
  if (facts.callsSpecRows) return "runner de specRows";
  if (facts.coversUnattributed) return "cobre mutante sem atribuição";
  const covered = Array.isArray(facts.coveredFiles) ? facts.coveredFiles : [];
  const batch = new Set(Array.isArray(facts.batchFiles) ? facts.batchFiles : []);
  if (covered.some((f) => !batch.has(f))) return "cobertura fora do lote";
  const risky = facts.isRisk ?? isRiskDefault;
  if (facts.killsNothing && covered.some((f) => risky(f))) return "sem mortos em caminho de risco";
  return null;
}

// ------------------------------------------------------------------ AC-8

const SEGMENT = /^[A-Za-z0-9._-]+$/;

export function dedupeReportPath(pkg, subject) {
  if (!scopePackages().includes(pkg)) throw new Error(`pacote fora do escopo: ${pkg}`);
  if (typeof subject !== "string" || subject === "") throw new Error("assunto vazio");
  const parts = subject.split("/");
  const valid =
    parts.length > 1 &&
    parts[0] === "src" &&
    parts.every((s) => SEGMENT.test(s) && s !== "." && s !== "..") &&
    !subject.includes("__");
  if (!valid) throw new Error(`assunto inválido: ${subject}`);
  return `${DEDUPE_DIR}/${parts.join("__")}.json`;
}

// Where the CLI keeps what one batch measured and picked, beside its report.
// `@` never appears in a subject, so no subject's report can be one of these.
const auxPath = (reportRel, what) => reportRel.replace(/\.json$/, `@${what}.json`);

// ------------------------------------------------------- AC-9..AC-11

// The structured difference of two measurements: the messages of checkAfter
// plus what the evidence keeps of them.
function afterDiff({ before, after, removedByFile } = {}) {
  const messages = [];
  const lost = new Set();
  const coverageDrops = new Set();
  const countProblems = new Set();
  const bm = isObj(before?.mutants) ? before.mutants : {};
  const am = isObj(after?.mutants) ? after.mutants : {};
  for (const [m, status] of Object.entries(bm)) {
    if (!Object.hasOwn(am, m)) {
      messages.push(`mutante ausente depois: ${m}`);
      if (status === "Killed") lost.add(m);
    } else if (status === "Killed" && am[m] !== "Killed") {
      messages.push(`mutante deixou de morrer: ${m}`);
      lost.add(m);
    }
  }
  for (const m of Object.keys(am)) if (!Object.hasOwn(bm, m)) messages.push(`mutante novo depois: ${m}`);

  const bc = isObj(before?.coverage) ? before.coverage : {};
  const ac = isObj(after?.coverage) ? after.coverage : {};
  for (const [f, b] of Object.entries(bc)) {
    if (!Object.hasOwn(ac, f)) {
      messages.push(`arquivo sem cobertura depois: ${f}`);
      coverageDrops.add(f);
      continue;
    }
    const a = ac[f];
    const pairs = [
      ["linhas", "linhas cobertas", b?.lines, a?.lines],
      ["ramos", "ramos cobertos", b?.branches, a?.branches],
    ];
    for (const [what, covered, x, y] of pairs) {
      if (x?.total !== y?.total) {
        messages.push(`total de ${what} mudou em ${f}: ${x?.total} → ${y?.total}`);
        coverageDrops.add(f);
      }
      if ((y?.covered ?? 0) < (x?.covered ?? 0)) {
        messages.push(`${covered} caíram em ${f}: ${x?.covered} → ${y?.covered}`);
        coverageDrops.add(f);
      }
    }
  }

  const bt = isObj(before?.tests) ? before.tests : {};
  const at = isObj(after?.tests) ? after.tests : {};
  const removed = isObj(removedByFile) ? removedByFile : {};
  for (const [f, n] of Object.entries(bt)) {
    if (!Object.hasOwn(at, f)) {
      messages.push(`arquivo de teste sumiu: ${f}`);
      countProblems.add(f);
      continue;
    }
    const expected = n - (Number(removed[f]) || 0);
    if (at[f] !== expected) {
      messages.push(`contagem de ${f}: esperado ${expected}, achado ${at[f]}`);
      countProblems.add(f);
    }
  }
  for (const f of Object.keys(at)) {
    if (!Object.hasOwn(bt, f)) {
      messages.push(`arquivo de teste novo: ${f}`);
      countProblems.add(f);
    }
  }
  return {
    messages: messages.sort(byBytes),
    lost: [...lost].sort(byBytes),
    coverageDrops: [...coverageDrops].sort(byBytes),
    countProblems: [...countProblems].sort(byBytes),
  };
}

export function checkAfter({ before, after, removedByFile = {} } = {}) {
  return afterDiff({ before, after, removedByFile }).messages;
}

// ----------------------------------------------------------------- AC-12

const TEST_SUFFIX = /\.(?:spec\.ts|test\.ts|test\.tsx|db-spec\.ts)$/;
const SOURCE_EXT = /\.tsx?$/;
const SKIP_DIRS = new Set(["node_modules", "dist", "coverage"]);

function newlines(buf) {
  let n = 0;
  let i = -1;
  while ((i = buf.indexOf(10, i + 1)) !== -1) n++;
  return n;
}

export function countTestLoc(root, pkg) {
  const base = join(root, pkg);
  let testLoc = 0;
  let srcLoc = 0;
  const walk = (abs, rel) => {
    let dirents;
    try {
      dirents = readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of dirents) {
      const childRel = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) {
        if (!SKIP_DIRS.has(d.name)) walk(join(abs, d.name), childRel);
        continue;
      }
      if (!d.isFile()) continue;
      const isTest = TEST_SUFFIX.test(d.name);
      const isSource = !isTest && SOURCE_EXT.test(d.name) && childRel.startsWith("src/");
      if (!isTest && !isSource) continue;
      const n = newlines(readFileSync(join(abs, d.name)));
      if (isTest) testLoc += n;
      else srcLoc += n;
    }
  };
  walk(base, "");
  return { testLoc, srcLoc };
}

// ------------------------------------------------- AC-13, AC-14 evidence

const LEDGER_TITLE = "# Livro de testes redundantes removidos";
const LEDGER_HEADER = "| pacote | arquivo | teste | ação | gêmeo(s) | mortos | ids | eixo | Δ linhas |";
const LEDGER_SEPARATOR = "|---|---|---|---|---|---|---|---|---|";
const ACTIONS = { removed: "removido", merged: "fundido" };
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
// 8 or more digits, with space - . ( ) + between them (and an opening ( or +).
const DIGIT_RUN = /[(+]*\d(?:[ \-.()+]*\d){7,}/g;

const oneLine = (s) => String(s).replace(/\r\n|\r|\n/g, " ");

function omitPersonal(s) {
  let out = s;
  for (let prev = null; prev !== out; ) {
    prev = out;
    out = out.replace(EMAIL, "[omitido]").replace(DIGIT_RUN, "[omitido]");
  }
  return out;
}

// A table cell: one line, the pipe escaped, angle brackets as entities.
const cell = (s) => oneLine(s).replace(/\|/g, "\\|").replace(/</g, "&lt;").replace(/>/g, "&gt;").trim();
const nameCell = (s) => cell(omitPersonal(oneLine(s)));
// A twin key: only its test name can carry personal data.
const twinCell = (key) => cell(`${fileOfKey(key)}${SEP}${omitPersonal(oneLine(nameOfKey(key)))}`);

function ledgerRow(pkg, e) {
  const twins = e.twins.length ? e.twins.map(twinCell).join("; ") : e.kills === 0 ? "sem mortos" : "—";
  const delta = e.deltaLines > 0 ? `+${e.deltaLines}` : String(e.deltaLines);
  const cells = [
    cell(pkg),
    cell(e.file),
    nameCell(e.test),
    ACTIONS[e.action],
    twins,
    String(e.kills),
    e.ids.length ? cell(e.ids.join(", ")) : "—",
    e.axis ? cell(e.axis) : "—",
    delta,
  ];
  return `| ${cells.join(" | ")} |`;
}

export function ledgerMarkdown(evidence) {
  if (checkEvidence(evidence).length) throw new Error("evidência com problemas: rode checkEvidence");
  const rows = [];
  for (const b of evidence.batches) if (!b.reverted) for (const e of b.entries) rows.push([b.pkg, e]);
  rows.sort(([pa, a], [pb, b]) => byBytes(pa, pb) || byBytes(a.file, b.file) || byBytes(a.test, b.test));
  const lines = [LEDGER_TITLE, "", LEDGER_HEADER, LEDGER_SEPARATOR, ...rows.map(([pkg, e]) => ledgerRow(pkg, e))];
  const item = (label) => ([where, reason]) => `- ${where} — ${label}: ${omitPersonal(oneLine(reason ?? "—"))}`;
  const byWhere = (a, b) => byBytes(a[0], b[0]);
  const reverted = evidence.batches
    .filter((b) => b.reverted)
    .map((b) => [`${b.pkg}/${b.subject}`, b.reason])
    .sort(byWhere);
  if (reverted.length) lines.push("", "## Lotes revertidos", "", ...reverted.map(item("revertido")));
  const skipped = evidence.skipped.map((s) => [`${s.pkg}/${s.subject}`, s.reason]).sort(byWhere);
  if (skipped.length) lines.push("", "## Lotes não analisados", "", ...skipped.map(item("não analisado")));
  return `${lines.join("\n")}\n`;
}

const locOk = (l) => isObj(l) && Number.isInteger(l.testLoc) && l.testLoc >= 0 && Number.isInteger(l.srcLoc) && l.srcLoc >= 0;

function entryOk(e) {
  return (
    isObj(e) &&
    typeof e.file === "string" &&
    e.file !== "" &&
    typeof e.test === "string" &&
    Object.hasOwn(ACTIONS, e.action) &&
    isStrArr(e.twins) &&
    Number.isInteger(e.kills) &&
    e.kills >= 0 &&
    isStrArr(e.ids) &&
    (e.axis === null || typeof e.axis === "string") &&
    Number.isInteger(e.deltaLines)
  );
}

function batchOk(b) {
  if (!isObj(b) || typeof b.pkg !== "string" || typeof b.subject !== "string") return false;
  try {
    dedupeReportPath(b.pkg, b.subject);
  } catch {
    return false;
  }
  return (
    isNum(b.mutatedFiles) &&
    isNum(b.spentBeforeMinutes) &&
    isNum(b.minutes) &&
    typeof b.reverted === "boolean" &&
    (b.reason === null || typeof b.reason === "string") &&
    isStrArr(b.lost) &&
    isStrArr(b.coverageDrops) &&
    isStrArr(b.countProblems) &&
    isStrArr(b.afterTests) &&
    Array.isArray(b.entries) &&
    b.entries.every(entryOk)
  );
}

function evidenceOk(ev) {
  if (!isObj(ev) || !isNum(ev.budgetMinutes) || !isNum(ev.fileCap) || !isObj(ev.packages)) return false;
  if (!Array.isArray(ev.skipped) || !Array.isArray(ev.batches)) return false;
  if (!Object.values(ev.packages).every((p) => isObj(p) && locOk(p.before) && locOk(p.after))) return false;
  const skippedOk = (s) => isObj(s) && typeof s.pkg === "string" && typeof s.subject === "string" && typeof s.reason === "string";
  return ev.skipped.every(skippedOk) && ev.batches.every(batchOk);
}

// The problems of one batch's entries: inside the subject, a twin for every
// entry that kills, no twin that was removed, every twin alive afterwards, and
// no removed test still alive afterwards. A removed key that is also a twin is
// already "gêmeo removido" (AC-14.c); a merged test may keep its key as the
// name of its .each row.
function entryProblems(b) {
  const out = [];
  const where = `${b.pkg}/${b.subject}`;
  const removedKeys = new Set(b.entries.filter((e) => e.action === "removed").map((e) => `${e.file}${SEP}${e.test}`));
  const twinKeys = new Set(b.entries.flatMap((e) => e.twins));
  const after = new Set(b.afterTests);
  for (const e of b.entries) {
    const key = `${e.file}${SEP}${e.test}`;
    if (!e.file.startsWith(`${b.pkg}/`) || subjectOf(e.file) !== where) out.push(`entrada fora do lote ${where}: ${e.file}`);
    if (e.kills > 0 && !e.twins.length) out.push(`removido sem gêmeo: ${key}`);
    if (e.action === "removed" && after.has(key) && !twinKeys.has(key)) out.push(`removido ainda presente depois: ${key}`);
    for (const g of e.twins) {
      if (removedKeys.has(g)) out.push(`gêmeo removido: ${g}`);
      if (!after.has(g)) out.push(`gêmeo ausente depois: ${g}`);
    }
  }
  return out;
}

export function checkEvidence(evidence) {
  if (!evidenceOk(evidence)) return ["evidência inválida"];
  const problems = new Set();
  const { batches, skipped } = evidence;
  if (!batches.length && !skipped.length) problems.add("evidência sem lotes");
  const seen = new Map();
  for (const x of [...batches, ...skipped]) {
    const where = `${x.pkg}/${x.subject}`;
    seen.set(where, (seen.get(where) ?? 0) + 1);
  }
  for (const [where, n] of seen) if (n > 1) problems.add(`lote repetido: ${where}`);
  for (const b of batches) {
    const where = `${b.pkg}/${b.subject}`;
    if (b.verified !== true) problems.add(`lote sem verificação: ${where}`);
    if (b.mutatedFiles <= 0) problems.add(`lote ${where} sem arquivo mutado`);
    if (b.mutatedFiles > evidence.fileCap) problems.add(`lote ${where} acima do teto: ${b.mutatedFiles} > ${evidence.fileCap}`);
    if (b.spentBeforeMinutes >= evidence.budgetMinutes) problems.add(`lote ${where} começou com orçamento gasto`);
    if (b.reverted) {
      if (b.entries.length) problems.add(`lote revertido com entradas: ${where}`);
    } else {
      for (const m of b.lost) problems.add(`lote ${where} perdeu mutante: ${m}`);
      for (const f of b.coverageDrops) problems.add(`lote ${where} perdeu cobertura: ${f}`);
      for (const f of b.countProblems) problems.add(`lote ${where} contagem errada: ${f}`);
    }
    for (const p of entryProblems(b)) problems.add(p);
  }
  const withEntries = new Set(batches.filter((b) => !b.reverted && b.entries.length).map((b) => b.pkg));
  for (const pkg of withEntries) {
    const loc = evidence.packages[pkg];
    if (!loc || loc.after.testLoc >= loc.before.testLoc) problems.add(`linhas de teste não caíram em ${pkg}`);
  }
  return [...problems].sort(byBytes);
}

// ----------------------------------------------------- AC-19, AC-20 text

const CALLEE = /(?<![\w$.])(xdescribe|fdescribe|describe|xtest|xit|fit|test|it)((?:\s*\.\s*[A-Za-z_$][\w$]*)*)\s*\(/g;
// Modifiers whose call comes before the title's: `.each([...])(title, fn)`.
const PRE_CALL = new Set(["each", "for", "skipIf", "runIf"]);
// printf placeholders and `$name` of a `.each` title.
const PLACEHOLDER = /%[psdifjoOc#$%]|\$[A-Za-z_$][\w$]*(?:\.[\w$]+)*/g;

function matchParen(masked, open) {
  let depth = 0;
  for (let i = open; i < masked.length; i++) {
    const c = masked[i];
    if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i;
  }
  return -1;
}

function nextNonSpace(text, from) {
  let i = from;
  while (i < text.length && /\s/.test(text[i])) i++;
  return i;
}

const ESCAPES = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", 0: "\0" };

// The string or template literal at `i` of the original text, as parts:
// { lit } text and { any } for a `${…}`. null when there is no literal.
function literalAt(text, i) {
  const q = text[i];
  if (q !== "'" && q !== '"' && q !== "`") return null;
  const parts = [];
  let cur = "";
  for (let k = i + 1; k < text.length; k++) {
    const c = text[k];
    if (c === "\\") {
      const n = text[k + 1];
      cur += ESCAPES[n] ?? n ?? "";
      k++;
      continue;
    }
    if (c === q) {
      if (cur) parts.push({ lit: cur });
      return parts.length ? parts : [{ lit: "" }];
    }
    if (q !== "`" && c === "\n") return null;
    if (q === "`" && c === "$" && text[k + 1] === "{") {
      if (cur) parts.push({ lit: cur });
      cur = "";
      parts.push({ any: true });
      let depth = 0;
      for (k += 1; k < text.length; k++) {
        if (text[k] === "{") depth++;
        else if (text[k] === "}" && --depth === 0) break;
      }
      continue;
    }
    cur += c;
  }
  return null;
}

// The parts of a `.each` title: placeholders become { any }.
function eachParts(parts) {
  const out = [];
  for (const p of parts) {
    if (p.any) {
      out.push(p);
      continue;
    }
    let last = 0;
    for (const m of p.lit.matchAll(PLACEHOLDER)) {
      if (m.index > last) out.push({ lit: p.lit.slice(last, m.index) });
      out.push(m[0] === "%%" ? { lit: "%" } : { any: true });
      last = m.index + m[0].length;
    }
    if (last < p.lit.length) out.push({ lit: p.lit.slice(last) });
  }
  return out;
}

// Every describe/it/test call of a test file, in source order: kind, whether
// it is disabled, its title (parts; `literal` when it is one plain string) and
// the span of the call.
function testCalls(text) {
  const masked = maskCode(text);
  const calls = [];
  CALLEE.lastIndex = 0;
  for (let m = CALLEE.exec(masked); m; m = CALLEE.exec(masked)) {
    const base = m[1];
    const mods = m[2]
      .split(".")
      .map((s) => s.trim())
      .filter(Boolean);
    let open = m.index + m[0].length - 1;
    // `.each` over a tagged template: the template stands where the table call would.
    const gap = text.slice(m.index + base.length + m[2].length, open);
    const preCall = mods.some((x) => PRE_CALL.has(x)) && !(mods.includes("each") && gap.includes("`"));
    if (preCall) {
      const close = matchParen(masked, open);
      if (close === -1) continue;
      const next = nextNonSpace(masked, close + 1);
      if (masked[next] !== "(") continue;
      open = next;
    }
    const end = matchParen(masked, open);
    if (end === -1) continue;
    const each = mods.includes("each") || mods.includes("for");
    const raw = literalAt(text, nextNonSpace(text, open + 1));
    const parts = raw ? (each ? eachParts(raw) : raw) : [{ any: true }];
    const literal = Boolean(raw) && !each && parts.every((p) => !p.any);
    calls.push({
      start: m.index,
      end,
      describe: base.endsWith("describe"),
      disabled: base.startsWith("x") || mods.includes("skip") || mods.includes("todo"),
      each,
      parts,
      literal,
      title: literal ? parts.map((p) => p.lit).join("") : null,
    });
  }
  return calls;
}

// The tests of a file with the describe chain above each one.
export function testsWithChain(text) {
  const out = [];
  const stack = [];
  for (const c of testCalls(text)) {
    while (stack.length && stack.at(-1).end < c.start) stack.pop();
    if (c.describe) stack.push(c);
    else out.push({ call: c, chain: [...stack] });
  }
  return out;
}

export function skippedTests(file, text) {
  const out = [];
  for (const { call, chain } of testsWithChain(String(text ?? ""))) {
    if (!call.disabled && !chain.some((d) => d.disabled)) continue;
    if (!call.literal || !chain.every((d) => d.literal)) continue;
    const key = `${file}${SEP}${[...chain.map((d) => d.title), call.title].join(" ")}`;
    if (!out.includes(key)) out.push(key);
  }
  return out;
}

const ID = /(?<![\p{L}\p{N}_])(?:AC|R)-\d+(?![\p{L}\p{N}_])/gu;

export function testIds(text) {
  return sortedUnique(String(text ?? "").match(ID) ?? []);
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The blocks of a file's tests, each with the pattern its full name matches
// (a `.each` title or a template stands for any text) and its source text.
function testBlocks(text) {
  return testsWithChain(text).map(({ call, chain }) => {
    const parts = [];
    [...chain, call].forEach((c, i) => {
      if (i) parts.push({ lit: " " });
      parts.push(...c.parts);
    });
    const source = parts.map((p) => (p.any ? "[\\s\\S]*?" : escapeRe(p.lit))).join("");
    const body = text.slice(call.start, call.end + 1);
    return { pattern: new RegExp(`^${source}$`), body, lines: newlines(Buffer.from(body)) + 1, each: call.each };
  });
}

// ------------------------------------------------------------------- CLI

class Fail extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const USAGE =
  `uso: ${gcli("test-dedupe")} measure <pacote> <assunto> | pick <pacote> <assunto> | ` +
  "verify <pacote> <assunto> --evidence <json> | ledger --evidence <json> --out <md>";
const FLAGS = new Set(["--evidence", "--out"]);
const COMMANDS = {
  measure: { positional: 2, flags: [] },
  pick: { positional: 2, flags: [] },
  verify: { positional: 2, flags: ["--evidence"] },
  ledger: { positional: 0, flags: ["--evidence", "--out"] },
};

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const spec = Object.hasOwn(COMMANDS, cmd ?? "") ? COMMANDS[cmd] : null;
  if (!spec) throw new Fail(2, USAGE);
  const positional = [];
  const flags = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (FLAGS.has(a)) {
      if (!spec.flags.includes(a) || i + 1 >= rest.length || a in flags) throw new Fail(2, USAGE);
      flags[a] = rest[++i];
    } else if (a.startsWith("--")) throw new Fail(2, USAGE);
    else positional.push(a);
  }
  if (positional.length !== spec.positional || spec.flags.some((f) => !(f in flags))) throw new Fail(2, USAGE);
  return { cmd, positional, flags };
}

function readJson(file, what) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    throw new Fail(2, `${what} ilegível: ${file} (${e.code ?? e.message})`);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Fail(2, `${what} ilegível: ${file} (${e.message})`);
  }
}

// The evidence of --evidence; a missing file is an empty evidence.
function readEvidence(file) {
  const evidence = existsSync(file)
    ? readJson(file, "evidência")
    : { budgetMinutes: BUDGET_MINUTES, fileCap: FILE_CAP, packages: {}, skipped: [], batches: [] };
  if (!isObj(evidence) || !Array.isArray(evidence.batches) || !Array.isArray(evidence.skipped) || !isObj(evidence.packages))
    throw new Fail(2, `evidência ilegível: ${file}`);
  return evidence;
}

function writeJsonAtomic(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, file);
}

const entryFor = (pkg) => registry().find((e) => e.id === pkg);
const round2 = (x) => Math.round(x * 100) / 100;
const minutesSince = (t0) => round2((Date.now() - t0) / 60000);
const repoRel = (root, abs) => toPosix(relative(root, abs));

// The package's Stryker run mark — the one gate-mutate.mjs takes — so two
// runs never share its in-place targets nor its backup. A live holder refuses
// the run before anything is measured or recorded; what a dead one left
// instrumented is put back from its backup first. Release with unmarkRun.
function claimPackage(root, entry) {
  const reg = [entry];
  const other = liveRuns(root, reg)[0];
  if (other)
    throw new Fail(2, `outra execução com Stryker viva em ${entry.id} (pid ${other.pid}): espere terminar; nada foi medido nem gravado`);
  markRun(root, entry.id); // atomic: a run that took the mark since the check makes it throw (exit 2)
  const { restored, errors } = restoreDeadRuns(root, reg);
  if (errors.length) {
    unmarkRun(root, entry.id);
    throw new Fail(2, `backup de execução morta recusado: ${errors.join("; ")}`);
  }
  if (restored.length) process.stderr.write(`test-dedupe: execução morta deixou fonte instrumentada — restaurado ${restored.join(", ")}\n`);
}

function spentOf(root, pkg) {
  const file = join(root, pkg, SPENT);
  if (!existsSync(file)) return [];
  const list = readJson(file, "contagem de minutos");
  if (!Array.isArray(list) || !list.every((s) => isObj(s) && isNum(s.minutes))) throw new Fail(2, `contagem de minutos ilegível: ${file}`);
  return list;
}

// Minutes of every run of the three packages so far.
const spentMinutes = (root) => round2(scopePackages().reduce((s, p) => s + spentOf(root, p).reduce((t, x) => t + x.minutes, 0), 0));

// The package's tally, read, changed by `fn` (list → new list) and rewritten
// under its own mutex.
function editSpent(root, pkg, fn) {
  const file = join(root, pkg, SPENT);
  withLockSync(`${file}.lock`, () => writeJsonAtomic(file, fn(spentOf(root, pkg))));
}

// One run's line in its package's tally, written open (0 minutes) before the
// run waits for its slot. `start` — called first thing inside the
// withHeavySlot callback — starts its clock, so the queue wait is never
// charged; `close` writes its minutes in place of the open line and returns
// them. A run that never comes back to close it (exit 75 of a preemption, a
// signal) closes it at exit.
function openSpent(root, pkg, subject, command) {
  const line = { subject, command, minutes: 0, at: new Date().toISOString(), pid: process.pid };
  editSpent(root, pkg, (list) => [...list, { ...line, open: true }]);
  let t0 = null;
  const close = () => {
    process.off("exit", atExit);
    const minutes = t0 === null ? 0 : minutesSince(t0);
    editSpent(root, pkg, (list) => [...list.filter((s) => s.pid !== line.pid || s.at !== line.at), { ...line, minutes }]);
    return minutes;
  };
  const atExit = () => {
    try {
      close();
    } catch (e) {
      process.stderr.write(`test-dedupe: minutos não gravados: ${e.message}\n`);
    }
  };
  process.on("exit", atExit);
  return {
    start() {
      t0 = Date.now();
    },
    close,
  };
}

// The test files of a subject (package-relative), as the package's runner
// finds them: the db-spec and e2e-spec files never run there.
function subjectTestFiles(root, entry, subject) {
  const dir = posix.dirname(subject);
  const base = posix.basename(subject);
  let names = [];
  try {
    names = readdirSync(join(root, entry.dir, dir), { withFileTypes: true })
      .filter((d) => d.isFile())
      .map((d) => d.name);
  } catch {
    return [];
  }
  return names
    .filter((n) => n.startsWith(`${base}.`) && entry.testFile.test(n) && !DB_SPEC.test(n) && !E2E_SPEC.test(n))
    .map((n) => `${dir}/${n}`)
    .sort(byBytes);
}

// Source a batch can mutate: code under the package's src/, not a test, not
// a declaration file.
const MUTABLE = /\.[cm]?[jt]sx?$/;
const isMutable = (pkg, file) =>
  file.startsWith(`${pkg}/src/`) && MUTABLE.test(file) && !file.endsWith(".d.ts") && !/\.(?:spec|test|db-spec|e2e-spec)\.[cm]?[jt]sx?$/.test(file);
// Coverage counts only for files under the src/ of a package of the registry.
const isSourceFile = (file) => registry().some((e) => file.startsWith(`${e.dir}/src/`));

function log(r, label) {
  process.stderr.write(`--- ${label} ---\n${r.stdout || ""}${r.stderr || ""}`);
}

// The package's `pretest` (the contracts build check), when it is a plain
// `node <script>` the registry's command runner accepts.
async function pretest(slot, root, entry) {
  const pkgDir = join(root, entry.dir);
  const json = existsSync(join(pkgDir, "package.json")) ? JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) : {};
  const cmd = json?.scripts?.pretest;
  if (typeof cmd !== "string" || !cmd.startsWith("node ")) return null;
  const { program, args } = commandProgram(cmd);
  const r = await slot.run(program, args, { cwd: pkgDir });
  log(r, `pretest ${entry.id}`);
  return r.status === 0 ? null : `pretest saiu ${r.status ?? r.signal}`;
}

// The command of one coverage run of `tests` (package-relative) with the
// package's own runner: JSON results (one count per test, each .each row
// included) and a json-summary of the coverage.
function runnerCommand(entry, pkgDir, tests, results, covDir) {
  const jest = join(pkgDir, "node_modules", "jest", "bin", "jest.js");
  const jestArgs = [
    "--ci",
    "--coverage",
    "--coverageReporters=json-summary",
    `--coverageDirectory=${covDir}`,
    "--json",
    `--outputFile=${results}`,
    "--runTestsByPath",
    ...tests,
  ];
  if (entry.runner === "jest") return [jest, ...jestArgs];
  if (entry.runner === "jest-esm") return ["--experimental-vm-modules", jest, ...jestArgs];
  if (entry.runner === "vitest")
    return [
      join(pkgDir, "node_modules", "vitest", "vitest.mjs"),
      "run",
      "--coverage.enabled=true",
      "--coverage.provider=v8",
      "--coverage.reporter=json-summary",
      `--coverage.reportsDirectory=${covDir}`,
      "--reporter=json",
      `--outputFile=${results}`,
      ...tests,
    ];
  throw new Fail(2, `executor desconhecido: ${entry.runner}`);
}

// One coverage run: { tests: Record<file, count>, coverage: Record<file, {lines, branches}> }
// with repo-relative files, or { error }.
async function coverageRun(slot, root, entry, tests) {
  const pkgDir = join(root, entry.dir);
  const tmp = mkdtempSync(join(tmpdir(), "test-dedupe-cov-"));
  try {
    const results = join(tmp, "results.json");
    const covDir = join(tmp, "coverage");
    const r = await slot.run(process.execPath, runnerCommand(entry, pkgDir, tests, results, covDir), { cwd: pkgDir });
    log(r, `cobertura ${entry.id}`);
    if (r.status !== 0) return { error: `execução com cobertura saiu ${r.status ?? r.signal}` };
    const summaryFile = join(covDir, "coverage-summary.json");
    if (!existsSync(results) || !existsSync(summaryFile)) return { error: "execução com cobertura sem relatório" };
    const json = JSON.parse(readFileSync(results, "utf8"));
    const summary = JSON.parse(readFileSync(summaryFile, "utf8"));
    const counts = {};
    for (const t of json.testResults ?? []) {
      counts[repoRel(root, resolve(pkgDir, t.name))] = (t.assertionResults ?? []).length;
    }
    const coverage = {};
    for (const [file, c] of Object.entries(summary)) {
      if (file === "total") continue;
      coverage[repoRel(root, resolve(pkgDir, file))] = {
        lines: { covered: c.lines?.covered ?? 0, total: c.lines?.total ?? 0 },
        branches: { covered: c.branches?.covered ?? 0, total: c.branches?.total ?? 0 },
      };
    }
    return { tests: counts, coverage };
  } catch (e) {
    return { error: `execução com cobertura ilegível: ${e.message}` };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// Stryker over `mutate` (package-relative), judged by `tests`, perTest with
// --disableBail; the report goes to `reportRel` (a wrapper config overrides
// the jsonReporter file, so the gate's mutation.json is never touched). The
// in-place targets are backed up where gate-mutate.mjs and the heavy queue's
// preemption look for them, and put back if Stryker leaves one behind.
async function strykerRun(slot, root, entry, tests, mutate, reportRel) {
  const pkgDir = join(root, entry.dir);
  const reportAbs = join(pkgDir, reportRel);
  rmSync(reportAbs, { force: true });
  mkdirSync(dirname(reportAbs), { recursive: true });
  const before = new Map(mutate.filter((f) => existsSync(join(pkgDir, f))).map((f) => [f, readFileSync(join(pkgDir, f), "utf8")]));
  const dirty = [...before].filter(([, text]) => text.includes("stryMutAct_")).map(([f]) => f);
  if (dirty.length) return { error: `alvo ainda instrumentado pelo Stryker: ${dirty.join(", ")}` };
  const backup = join(pkgDir, BACKUP);
  mkdirSync(dirname(backup), { recursive: true });
  writeFileSync(backup, JSON.stringify(Object.fromEntries(before)));
  const tmp = mkdtempSync(join(tmpdir(), "test-dedupe-stryker-"));
  try {
    const config = join(tmp, "stryker.dedupe.config.mjs");
    const base = pathToFileURL(join(pkgDir, "stryker.config.mjs")).href;
    writeFileSync(
      config,
      `import base from ${JSON.stringify(base)};\n` +
        "export default {\n  ...base,\n  coverageAnalysis: \"perTest\",\n  disableBail: true,\n" +
        `  jsonReporter: { ...(base.jsonReporter ?? {}), fileName: ${JSON.stringify(reportRel)} },\n};\n`,
    );
    const args = ["run", config, "--mutate", mutate.join(","), "--disableBail", "--coverageAnalysis", "perTest"];
    // GATED_ENGINE: where the package's stryker.config.mjs loads stryker-gate-options.mjs from.
    const env = { ...strykerChildEnv(process.env, { GATE_MUTATE_TESTS: JSON.stringify(tests), GATE_MUTATE_FILES: JSON.stringify([...before.keys()]) }), ...engineEnv() };
    const r = await slot.run(join(pkgDir, "node_modules", ".bin", "stryker"), args, { cwd: pkgDir, env });
    log(r, `stryker ${entry.id}`);
    for (const name of readdirSync(pkgDir)) if (/^stryker-setup-\d+\.js$/.test(name)) rmSync(join(pkgDir, name), { force: true });
    const restored = [];
    for (const [f, text] of before) {
      const abs = join(pkgDir, f);
      if (!existsSync(abs) || readFileSync(abs, "utf8") !== text) {
        writeFileSync(abs, text);
        restored.push(`${entry.dir}/${f}`);
      }
    }
    if (restored.length) return { error: `o Stryker deixou fonte mutada — restaurado ${restored.join(", ")}` };
    if (r.status !== 0) return { error: `Stryker saiu ${r.status ?? r.signal}` };
    if (!existsSync(reportAbs)) return { error: `Stryker sem relatório em ${entry.dir}/${reportRel}` };
    try {
      return { report: JSON.parse(readFileSync(reportAbs, "utf8")) };
    } catch (e) {
      return { error: `relatório do Stryker ilegível: ${e.message}` };
    }
  } finally {
    rmSync(backup, { force: true });
    rmSync(tmp, { recursive: true, force: true });
  }
}

// The report with every file key repo-relative (Stryker writes them relative
// to the package): the shape killSets reads.
function repoReport(report, root, pkgDir) {
  if (!isObj(report)) return report;
  const fix = (k) => (k === "" ? k : repoRel(root, isAbsolute(k) ? k : join(pkgDir, k)));
  const remap = (o) => (isObj(o) ? Object.fromEntries(Object.entries(o).map(([k, v]) => [fix(k), v])) : o);
  return { ...report, files: remap(report.files), testFiles: remap(report.testFiles) };
}

function mutantStatuses(report) {
  const out = {};
  for (const [file, data] of Object.entries(report.files ?? {})) {
    for (const m of data?.mutants ?? []) out[mutantKey(file, m)] = m.status;
  }
  return out;
}

const subsetOf = (o, keys) => Object.fromEntries(keys.filter((k) => Object.hasOwn(o, k)).map((k) => [k, o[k]]));

// The per-test facts pick and verify need, read from the texts at measure
// time (before any edit): ids, an estimate of the lines a removal cuts, the
// risk axes of what the test kills.
function testFactsOf(kills, texts, axesOf) {
  const parsed = new Map();
  const blocksOf = (file) => {
    if (!parsed.has(file)) {
      const text = texts[file];
      parsed.set(file, text === undefined ? null : { blocks: testBlocks(text), ids: testIds(text) });
    }
    return parsed.get(file);
  };
  const facts = {};
  for (const [key, ms] of Object.entries(kills)) {
    const name = nameOfKey(key);
    const info = blocksOf(fileOfKey(key));
    const blocks = info ? info.blocks.filter((b) => b.pattern.test(name)) : [];
    // A test whose block is not found names, to be safe, every id of its file.
    const ids = blocks.length
      ? testIds([name, ...blocks.map((b) => b.body)].join("\n"))
      : sortedUnique([...testIds(name), ...(info?.ids ?? [])]);
    const deltaLines = blocks.length === 1 && !blocks[0].each ? -blocks[0].lines : -1;
    const axes = axesOf(sortedUnique(ms.map(mutantFile).filter(Boolean)));
    facts[key] = { ids, deltaLines, axis: axes.length ? axes.join(", ") : null };
  }
  return facts;
}

async function measureCommand(root, pkg, subject) {
  const reportRel = dedupeReportPath(pkg, subject);
  const entry = entryFor(pkg);
  const pkgDir = join(root, entry.dir);
  const testFiles = subjectTestFiles(root, entry, subject);
  if (!testFiles.length) throw new Fail(2, `nenhum arquivo de teste no assunto ${pkg}/${subject}`);
  // A batch starts only while the minutes spent are under the budget.
  const spentBefore = spentMinutes(root);
  if (spentBefore >= BUDGET_MINUTES) throw new Fail(2, `orçamento gasto (${spentBefore} ≥ ${BUDGET_MINUTES} min): nenhum lote novo`);
  claimPackage(root, entry);
  let line = null;
  let measurement;
  try {
    line = openSpent(root, entry.dir, subject, "measure");
    measurement = await measureClaimed(root, entry, subject, reportRel, testFiles, spentBefore, line.start);
  } finally {
    unmarkRun(root, entry.id);
    const minutes = line ? line.close() : 0;
    if (measurement) measurement.minutes = minutes;
  }
  const measureFile = join(pkgDir, auxPath(reportRel, "measure"));
  writeJsonAtomic(measureFile, measurement);
  const summary = {
    pkg,
    subject,
    report: `${entry.dir}/${reportRel}`,
    measurement: repoRel(root, measureFile),
    mutatedFiles: measurement.mutatedFiles.length,
    tests: Object.keys(measurement.kills).length,
    minutes: measurement.minutes,
    skipped: measurement.skipped,
  };
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  return measurement.failed ? 2 : 0;
}

// The measurement of one batch, with the package's run mark held;
// `startClock` once the heavy slot is granted.
async function measureClaimed(root, entry, subject, reportRel, testFiles, spentBefore, startClock) {
  const pkg = entry.id;
  const pkgDir = join(root, entry.dir);
  const baseline = join(pkgDir, BASELINE);
  if (!existsSync(baseline)) writeJsonAtomic(baseline, countTestLoc(root, pkg));
  const files = testFiles.map((f) => `${entry.dir}/${f}`);
  const texts = Object.fromEntries(files.map((f) => [f, readFileSync(join(root, f), "utf8")]));
  const measurement = {
    pkg,
    subject,
    measuredAt: new Date().toISOString(),
    spentBeforeMinutes: spentBefore,
    minutes: 0,
    skipped: null,
    failed: false,
    testFiles: files,
    testFileLines: Object.fromEntries(files.map((f) => [f, newlines(Buffer.from(texts[f]))])),
    coveredFiles: [],
    mutatedFiles: [],
    before: { mutants: {}, coverage: {}, tests: {} },
    kills: {},
    unattributed: [],
    coversUnattributed: [],
    files: Object.fromEntries(
      files.map((f) => [f, { readsSourceAsText: readsSourceAsText(texts[f]), callsSpecRows: /\bspecRows\s*\(/.test(maskCode(texts[f])) }]),
    ),
    testFacts: {},
  };
  const skip = (reason, failed) => Object.assign(measurement, { skipped: reason, failed });
  await withHeavySlot("run", async (slot) => {
    startClock();
    const pre = await pretest(slot, root, entry);
    if (pre) return skip(pre, true);
    const cov = await coverageRun(slot, root, entry, testFiles);
    if (cov.error) return skip(cov.error, true);
    const covered = Object.keys(cov.coverage)
      .filter((f) => cov.coverage[f].lines.covered > 0 && isSourceFile(f))
      .sort(byBytes);
    const mutated = covered.filter((f) => isMutable(entry.dir, f));
    Object.assign(measurement, { coveredFiles: covered, mutatedFiles: mutated });
    measurement.before.coverage = subsetOf(cov.coverage, mutated);
    measurement.before.tests = subsetOf(cov.tests, files);
    if (!mutated.length) return skip("sem arquivo mutado", false);
    if (mutated.length > FILE_CAP) return skip(`acima do teto (${mutated.length} > ${FILE_CAP})`, false);
    const run = await strykerRun(
      slot,
      root,
      entry,
      testFiles,
      mutated.map((f) => f.slice(entry.dir.length + 1)),
      reportRel,
    );
    if (run.error) return skip(run.error, true);
    const report = repoReport(run.report, root, pkgDir);
    try {
      const { kills, unattributed } = killSets(report);
      for (const f of files) for (const key of skippedTests(f, texts[f])) if (!Object.hasOwn(kills, key)) kills[key] = [];
      const read = fileReader(root);
      Object.assign(measurement, {
        kills,
        unattributed,
        coversUnattributed: coveringUnattributed(report),
        testFacts: testFactsOf(kills, texts, (fs) => riskAxes(fs, read, registry())),
      });
      measurement.before.mutants = mutantStatuses(report);
    } catch (e) {
      return skip(`relatório recusado: ${e.message}`, true);
    }
    return null;
  });
  return measurement;
}

function readMeasurement(root, entry, reportRel) {
  const file = join(root, entry.dir, auxPath(reportRel, "measure"));
  if (!existsSync(file)) throw new Fail(2, `sem medição: rode measure antes (${repoRel(root, file)})`);
  const m = readJson(file, "medição");
  if (!isObj(m) || !isObj(m.kills) || !isObj(m.before) || !Array.isArray(m.mutatedFiles)) throw new Fail(2, `medição ilegível: ${file}`);
  return m;
}

// protectionReason for every test of a measurement, then pickRedundant.
function pickFor(root, m) {
  const isRisk = riskReader(root);
  const unattributed = new Set(m.coversUnattributed ?? []);
  const protections = {};
  for (const [key, ms] of Object.entries(m.kills)) {
    const file = fileOfKey(key);
    let reason;
    try {
      reason = protectionReason({
        file,
        ...(m.files?.[file] ?? {}),
        coversUnattributed: unattributed.has(key),
        coveredFiles: m.coveredFiles ?? [],
        batchFiles: m.mutatedFiles,
        killsNothing: ms.length === 0,
        isRisk,
      });
    } catch (e) {
      reason = e.message;
    }
    if (reason) protections[key] = reason;
  }
  const ids = Object.fromEntries(Object.keys(m.kills).map((k) => [k, m.testFacts?.[k]?.ids ?? []]));
  const { removed, twins } = pickRedundant({ kills: m.kills, protectedTests: Object.keys(protections), ids, isRisk });
  return { removed, twins, protections, ids };
}

function pickCommand(root, pkg, subject) {
  const reportRel = dedupeReportPath(pkg, subject);
  const entry = entryFor(pkg);
  const m = readMeasurement(root, entry, reportRel);
  const plan = { pkg, subject, skipped: m.skipped ?? null, removed: [], twins: {}, protected: {}, entries: [] };
  if (!m.skipped) {
    const { removed, twins, protections, ids } = pickFor(root, m);
    Object.assign(plan, {
      removed,
      twins,
      protected: protections,
      entries: removed.map((key) => ({
        file: fileOfKey(key),
        test: nameOfKey(key),
        action: "removed",
        twins: twins[key],
        kills: m.kills[key].length,
        ids: ids[key],
        axis: m.testFacts?.[key]?.axis ?? null,
        deltaLines: m.testFacts?.[key]?.deltaLines ?? -1,
      })),
    });
  }
  writeJsonAtomic(join(root, entry.dir, auxPath(reportRel, "pick")), plan);
  process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
  return 0;
}

function readPlan(root, entry, reportRel) {
  const file = join(root, entry.dir, auxPath(reportRel, "pick"));
  if (!existsSync(file)) return { entries: [] };
  const plan = readJson(file, "plano");
  if (!isObj(plan) || !Array.isArray(plan.entries ?? [])) throw new Fail(2, `plano ilegível: ${file}`);
  return { entries: plan.entries ?? [] };
}

// The plan's entries as evidence entries: kills, ids and axis from the
// measurement; deltaLines from the plan, else the file's change shared by the
// merges of that file once the removals took their estimate.
function evidenceEntries(root, m, plan) {
  const entries = plan.entries
    .filter((e) => isObj(e) && typeof e.file === "string" && typeof e.test === "string")
    .map((e) => {
      const key = `${e.file}${SEP}${e.test}`;
      const known = Object.hasOwn(m.kills, key);
      return {
        file: e.file,
        test: e.test,
        action: e.action === "merged" ? "merged" : "removed",
        twins: isStrArr(e.twins) ? e.twins : [],
        kills: known ? m.kills[key].length : 0,
        ids: m.testFacts?.[key]?.ids ?? [],
        axis: m.testFacts?.[key]?.axis ?? null,
        deltaLines: Number.isInteger(e.deltaLines) ? e.deltaLines : null,
        known,
      };
    });
  for (const file of new Set(entries.map((e) => e.file))) {
    const mine = entries.filter((e) => e.file === file);
    const open = mine.filter((e) => e.deltaLines === null);
    if (!open.length) continue;
    const now = existsSync(join(root, file)) ? newlines(readFileSync(join(root, file))) : 0;
    const change = now - (m.testFileLines?.[file] ?? now);
    const rest = change - mine.reduce((s, e) => s + (e.deltaLines ?? 0), 0);
    const share = Math.trunc(rest / open.length);
    open.forEach((e, i) => {
      e.deltaLines = share + (i === 0 ? rest - share * open.length : 0);
    });
  }
  return entries;
}

function readBaseline(root, pkg) {
  const file = join(root, pkg, BASELINE);
  if (!existsSync(file)) return null;
  try {
    const loc = JSON.parse(readFileSync(file, "utf8"));
    return locOk(loc) ? loc : null;
  } catch {
    return null;
  }
}

// before: kept, else the baseline of the package's first measure, else now
// (a package never measured was never edited). after: now — with the batch
// about to be reverted counted as already put back.
function refreshPackages(root, evidence, revert) {
  for (const p of scopePackages()) {
    const now = countTestLoc(root, p);
    const before = locOk(evidence.packages[p]?.before) ? evidence.packages[p].before : (readBaseline(root, p) ?? now);
    const after = { ...now };
    if (revert?.pkg === p) {
      for (const [f, lines] of Object.entries(revert.testFileLines ?? {})) {
        const cur = existsSync(join(root, f)) ? newlines(readFileSync(join(root, f))) : 0;
        after.testLoc += lines - cur;
      }
    }
    evidence.packages[p] = { before, after };
  }
}

async function verifyCommand(root, pkg, subject, evidencePath) {
  const reportRel = dedupeReportPath(pkg, subject);
  const entry = entryFor(pkg);
  const pkgDir = join(root, entry.dir);
  const evFile = resolve(process.cwd(), evidencePath);
  const evidence = readEvidence(evFile);
  const m = readMeasurement(root, entry, reportRel);
  const plan = readPlan(root, entry, reportRel);
  const same = (x) => x?.pkg === pkg && x?.subject === subject;
  // Under the evidence's mutex, on the file as it is now: the verifies of
  // other packages may have recorded their batches since it was read above.
  const record = (batch, skippedReason, revert) =>
    withLockSync(`${evFile}.lock`, () => {
      const now = readEvidence(evFile);
      now.batches = now.batches.filter((b) => !same(b));
      now.skipped = now.skipped.filter((s) => !same(s));
      if (batch) now.batches.push(batch);
      else now.skipped.push({ pkg, subject, reason: skippedReason });
      refreshPackages(root, now, revert ? { pkg: entry.dir, testFileLines: m.testFileLines } : null);
      writeJsonAtomic(evFile, now);
    });
  const say = (value) => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
  if (m.skipped) {
    record(null, m.skipped, false);
    say({ pkg, subject, skipped: m.skipped });
    return 0;
  }
  // Spent before the batch: what its measure saw (every run of the tally),
  // never less than the minutes of the other analysed batches.
  const spent = evidence.batches.filter((b) => !same(b)).reduce((s, b) => s + (isNum(b.minutes) ? b.minutes : 0), 0);
  const spentBefore = round2(Math.max(spent, isNum(m.spentBeforeMinutes) ? m.spentBeforeMinutes : 0));
  const budget = isNum(evidence.budgetMinutes) ? evidence.budgetMinutes : BUDGET_MINUTES;
  if (spentBefore >= budget) {
    const reason = `orçamento gasto (${spentBefore} ≥ ${budget} min)`;
    record(null, reason, true);
    say({ pkg, subject, skipped: reason });
    return 2;
  }
  claimPackage(root, entry);
  const testFiles = m.testFiles.map((f) => f.slice(entry.dir.length + 1));
  const mutate = m.mutatedFiles.map((f) => f.slice(entry.dir.length + 1));
  let failure = null;
  let after = null;
  let afterTests = [];
  let verifyMinutes = 0;
  let line = null;
  try {
    line = openSpent(root, entry.dir, subject, "verify");
    await withHeavySlot("run", async (slot) => {
      line.start();
      failure = await pretest(slot, root, entry);
      if (failure) return;
      const cov = await coverageRun(slot, root, entry, testFiles);
      if (cov.error) return (failure = cov.error);
      const run = await strykerRun(slot, root, entry, testFiles, mutate, auxPath(reportRel, "after"));
      if (run.error) return (failure = run.error);
      const report = repoReport(run.report, root, pkgDir);
      try {
        afterTests = Object.keys(killSets(report).kills).sort(byBytes);
      } catch (e) {
        return (failure = `relatório recusado: ${e.message}`);
      }
      after = {
        mutants: mutantStatuses(report),
        coverage: subsetOf(cov.coverage, m.mutatedFiles),
        tests: subsetOf(cov.tests, m.testFiles),
      };
      return null;
    });
  } finally {
    unmarkRun(root, entry.id);
    verifyMinutes = line ? line.close() : 0;
  }
  const minutes = round2((isNum(m.minutes) ? m.minutes : 0) + verifyMinutes);
  if (failure) {
    const reason = `verificação falhou: ${failure}`;
    record(null, reason, true);
    say({ pkg, subject, skipped: reason });
    return 2;
  }
  const entries = evidenceEntries(root, m, plan);
  const removedByFile = {};
  for (const e of entries) if (e.action === "removed") removedByFile[e.file] = (removedByFile[e.file] ?? 0) + 1;
  const diff = afterDiff({ before: m.before, after, removedByFile });
  const approved = new Set(pickFor(root, m).removed);
  const extra = [];
  for (const e of entries) {
    const key = `${e.file}${SEP}${e.test}`;
    if (!e.known) extra.push(`entrada sem medição: ${key}`);
    else if (e.action === "removed" && !approved.has(key)) extra.push(`remoção fora do pick: ${key}`);
  }
  const clean = entries.map(({ known: _known, ...e }) => e);
  const batch = {
    pkg,
    subject,
    verified: true,
    mutatedFiles: m.mutatedFiles.length,
    spentBeforeMinutes: spentBefore,
    minutes,
    reverted: false,
    reason: null,
    lost: diff.lost,
    coverageDrops: diff.coverageDrops,
    countProblems: diff.countProblems,
    afterTests,
    entries: clean,
  };
  const problems = sortedUnique([...diff.messages, ...extra, ...entryProblems(batch)]);
  if (problems.length) Object.assign(batch, { reverted: true, reason: problems.join("; "), entries: [] });
  record(batch, null, batch.reverted);
  say({ pkg, subject, reverted: batch.reverted, problems, entries: clean.length, minutes });
  return batch.reverted ? 1 : 0;
}

function ledgerCommand(flags) {
  const evidence = readJson(resolve(process.cwd(), flags["--evidence"]), "evidência");
  const problems = checkEvidence(evidence);
  if (problems.length) {
    process.stderr.write(`evidência com problemas:\n${problems.map((p) => `- ${p}`).join("\n")}\n`);
    return 1;
  }
  const out = resolve(process.cwd(), flags["--out"]);
  const md = ledgerMarkdown(evidence);
  const front = existsSync(out) ? (readFileSync(out, "utf8").match(/^---\n[\s\S]*?\n---\n/)?.[0] ?? null) : null;
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, front ? `${front}\n${md}` : md);
  return 0;
}

async function main(argv) {
  try {
    const { cmd, positional, flags } = parseArgs(argv);
    if (cmd === "ledger") return ledgerCommand(flags);
    const [pkg, subject] = positional;
    try {
      dedupeReportPath(pkg, subject);
    } catch (e) {
      throw new Fail(2, e.message);
    }
    const root = findRoot(process.cwd());
    if (cmd === "measure") return await measureCommand(root, pkg, subject);
    if (cmd === "pick") return pickCommand(root, pkg, subject);
    return await verifyCommand(root, pkg, subject, flags["--evidence"]);
  } catch (e) {
    process.stderr.write(`test-dedupe: ${e.message}\n`);
    return e instanceof Fail ? e.code : 2;
  }
}

import { runAsMain } from './run-as-main.mjs';
const mainArgv1 = process.argv[1];
const mainUrl = import.meta.url;
if (runAsMain(mainArgv1, mainUrl)) {
  main(process.argv.slice(2)).then((code) => exitAfterFlush(code));
}
