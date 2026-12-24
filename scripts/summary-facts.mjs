#!/usr/bin/env node
// summary-facts — collects the FACTS the docs-stage summary artifact is built from.
//
//   node .claude/hooks/summary-facts.mjs            # JSON facts for the active item
//   node .claude/hooks/summary-facts.mjs --doc <path>   # read a specific item doc
//   node .claude/hooks/summary-facts.mjs --base <ref>   # diff base (default: development, then main)
//   node .claude/hooks/summary-facts.mjs --state <file> # an archived state, used when no item is live (after `finish`)
//
// Why a command and not prose: the summary is the last thing the user reads
// about an item, so it is exactly where an agent's memory of the run is
// weakest and a confident invention costs the most. Everything the artifact
// claims — files touched, gate rounds, ACs, deferred work — comes from here,
// and whatever this script cannot find lands in `missing`, which the artifact
// renders as a gap instead of filling in from recollection.
//
// The page itself is rendered by `summary-page.mjs` from `collectFacts()`, and
// its verdict comes from `decide()` — never from the agent (summary-published-decision).
//
// It never writes state and never fails the pipeline: it prints facts, exit 0,
// with `missing` telling the caller what could not be established.

import { readFileSync, existsSync, readdirSync, statSync, realpathSync } from "node:fs";
import { join, isAbsolute } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseOrigin, finalOrigin, originProblems, originContext, originConditions } from "./origin.mjs";
import {
  findRoot,
  readState,
  docSection,
  proseBullets,
  labeled,
  isPlaceholder,
  missingProse,
  summaryText,
  SUMMARY_TOO_LONG,
  capFor,
  FINDINGS_SECTION,
  specRemovals,
  readLockAppends,
  itemBaseProblem,
  configBase,
  isPageUrl,
} from "./state.mjs";
import { isAridLine, SAMPLE_FILE, carryMode } from "./gate-mutate.mjs";
import { weakenedHits, snapshotTree, windowFrom, forkBase, headNow } from "./gate-diff.mjs";
import { riskAxes, fileReader } from "./risk-paths.mjs";
import { loadConfig } from "./config.mjs";
import * as specRows from "./spec-rows.mjs";
import { screensHold } from "./screens.mjs";
import { entryOf, loadPackages, packagesTouched, registryProblems } from "./packages.mjs";
import { okfStatus } from "./okf-check.mjs";
import { parseSection } from "./token-ledger.mjs";
import { retireDeps, retireFacts, retireProblems } from "./retire.mjs";
import { effectiveWaiver } from "./interview.mjs";
import { itemIdsIn, baseTestFiles, existingTestFiles, justifiedTestFiles } from "./test-fold.mjs";
import { L, reEsc } from "./locale.mjs";

// `diff.packages`: the registry's entries (packages.mjs, in registry order),
// then these areas of the tree.
const AREAS = [
  ["e2e", /^e2e\//],
  ["docs", /^docs\//],
  ["pipeline", /^\.claude\//],
];
const CODE = /\.(?:[cm]?[jt]sx?|go)$/;
// `*.db-spec.ts` (Postgres-backed server specs) is a test too — the same set
// gate-mechanic.mjs counts. Without it, an AC pinned only by a db-spec read as
// "no test names it" and the page decided DO NOT MERGE (feature db-indices).
// `*_test.go`: the Go fork's own tests, reached through the
// submodule expansion below (fix summary-facts-evidence-go-each-submodule).
export const isTest = (p) => /\.(spec|test|db-spec)\.[cm]?[jt]sx?$|^e2e\/|\.e2e-spec\.ts$|[^/]_test\.go$/.test(p);
// The AC line of a criterion only the gate can prove: green before the change
// exists, so no test can go RED for it (e.g. "every existing spec passes").
export const GATE_PROOF_MARKER = L("marker.gateProof");
// pipeline-examples-autonomy AC-37/39: the two warnings a flow 2 item must
// explain in its doc when they apply.
export const CAP_SECTION = L("heading.capWarnings");
export const WEAKENED_TESTS_SECTION = L("heading.weakenedTests");
// A `_(none)_` placeholder bullet, in the doc's language.
const NONE_BULLET = new RegExp(`^_?\\(${reEsc(L("placeholder.none"))}\\)_?$`, "i");
// A labelled value: `**<label>:** <value>` (`label` a RegExp source).
const labelRe = (label) => new RegExp(`\\*\\*${label}:\\*\\*\\s*(.+)$`, "m");
// git's empty tree: the "old" side of a submodule the item adds.
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
// A test file whose text can be read: e2e/ also holds screenshots and stubs.
const isTestCode = (p) => isTest(p) && CODE.test(p);
const isCode = (p) => CODE.test(p) && !isTest(p) && !/^docs\//.test(p) && !p.endsWith(".d.ts");
// Product source — any package of the registry: content-based risk tags only
// mean something here. The pipeline's own hooks talk about guards and locks
// all day.
const isProductIn = (registry) => (p) => entryOf(p, registry) !== null;

/**
 * Which image urls count as visual proof — ONE rule, read by the facts (the
 * decision) and by the page (what gets painted), so the two can never count
 * differently (A1).
 *
 * `https://…`, or the Artifact asset store's own url: the store serves an
 * upload at a RELATIVE `/_blob/<32 lowercase hex>` on the page's origin and
 * says to use it verbatim — which is exactly what the pipeline tells the agent
 * to paste (fix visual-proof-asset-artifact). Nothing else relative: not any
 * path, not `..`, not protocol-relative `//host`.
 */
export const isProofImageUrl = (u) =>
  /^https:\/\/[^\s"'<>]+$/.test(u ?? "") || /^\/_blob\/[0-9a-f]{32}$/.test(u ?? "");

// Risk tags (AC-10) and their weight in the reading guide (AC-14).
export const RISK_WEIGHT = { schema: 5, money: 5, perms: 4, concurrency: 4, socket: 3, ingestion: 3, config: 2 };
const PATH_TAGS = [
  ["schema", /(^|\/)prisma\/schema\.prisma$|(^|\/)migrations\//],
  ["socket", /^socket\//],
  ["config", /(^|\/)\.env(\.[\w-]+)?$|(^|\/)docker-compose[^/]*\.ya?ml$|(^|\/)package\.json$/],
];
const CONTENT_TAGS = [
  ["perms", /\b(perms?|permiss\w*|tenant\w*|account_?id|guards?)\b/i],
  ["money", /\b(price|pricing|payment|billing|invoice|charge|refund)/i],
  ["concurrency", /\$transaction|SET NX|\block\b|FOR UPDATE/i],
  ["ingestion", /webhook|inbound|ingest/i],
];
// CONTENT_TAGS plus the project's own words: gated.config.json `permsContent`
// tags perms, `moneyContent` tags money.
function contentTags(root) {
  let cfg;
  try {
    cfg = loadConfig(root);
  } catch {
    return CONTENT_TAGS;
  }
  return [...CONTENT_TAGS, ...cfg.permsContent.map((re) => ["perms", re]), ...cfg.moneyContent.map((re) => ["money", re])];
}
// Statements a down-migration cannot undo without losing data or type values.
const IRREVERSIBLE = [
  /ALTER\s+TYPE[\s\S]*\bADD\s+VALUE\b/i,
  /\bDROP\s+(TABLE|COLUMN|TYPE)\b/i,
  /\bALTER\s+COLUMN[\s\S]*\bTYPE\b/i,
  /\bRENAME\b/i,
];
// A test case opening, for the deltas (AC-16).
const TEST_CASE = /^\s*(?:it|test)(?:\.(?:each|only|skip|todo|concurrent))?\s*[(`]/;
// Focus and skip markers, anchored to a call at line start so a test that
// merely mentions `it.only(` in a string is not reported (AC-8).
// Playwright chains through `test.describe` (also `.serial`/`.parallel`) and
// parks tests with `fixme`; Jest has `fit`/`fdescribe`.
const FOCUS = [
  [
    "only",
    /^\s*(?:(?:test\.)?(?:it|test|describe(?:\.(?:serial|parallel))?|context|suite)\.only|f(?:it|test|describe))\s*\(/,
  ],
  [
    "skip",
    /^\s*(?:test\.)?(?:it|test|describe(?:\.(?:serial|parallel))?|context|suite)\.(?:skip|skipIf|runIf|fixme)\s*\(|^\s*x(?:it|test|describe)\s*\(/,
  ],
  ["todo", /^\s*(?:test\.)?(?:it|test)\.todo\s*\(/],
];
// Go parks a test from inside its body: an added `t.Skip(`/`SkipNow(`/
// `Skipf(` in a `_test.go` is the same condition as a JS `it.skip(`.
const GO_FOCUS = [["skip", /^\s*\w+\.Skip(?:Now|f)?\s*\(/]];
const MUTATION_REPORT = "reports/mutation/mutation.json";
const KILLED = new Set(["Killed", "CompileError", "RuntimeError"]);

// ------------------------------------------------------------------ helpers
function gitIn(root) {
  const run = (args) => spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return {
    out: (args) => {
      const r = run(args);
      return r.status === 0 ? r.stdout.trim() : null;
    },
    raw: (args) => {
      const r = run(args);
      return r.status === 0 ? r.stdout : null;
    },
    ok: (args) => run(args).status === 0,
  };
}

function readText(root, path) {
  try {
    const text = readFileSync(join(root, path), "utf8");
    return text.includes("\0") ? null : text;
  } catch {
    return null;
  }
}

// `git diff -U0` per file: added lines (with their new line number), removed
// lines, and hunks. Untracked files are all-added.
function parseDiff(raw) {
  const files = new Map();
  let cur = null;
  let hunk = null;
  let line = 0;
  let oldPath = null;
  // `---`/`+++` are file headers only before the file's first `@@`; inside a
  // hunk they are a removed `-- …` / added `++ …` line (F13).
  let inHeader = false;
  for (const l of (raw ?? "").split("\n")) {
    if (l.startsWith("diff --git ")) {
      cur = null;
      hunk = null;
      oldPath = null;
      inHeader = true;
      continue;
    }
    if (inHeader && l.startsWith("--- ")) {
      oldPath = l.slice(4) === "/dev/null" ? null : l.slice(4).replace(/^a\//, "");
      continue;
    }
    if (inHeader && l.startsWith("+++ ")) {
      const p = l.slice(4);
      // A deleted file keys on its old path: its removed lines are exactly
      // the test cases a deletion takes away (gate round 1, F8).
      const path = p === "/dev/null" ? oldPath : p.replace(/^b\//, "");
      if (!path) {
        cur = null;
        continue;
      }
      cur = { added: [], removed: [], hunks: [] };
      files.set(path, cur);
      continue;
    }
    if (!cur) continue;
    const h = l.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (h) {
      inHeader = false;
      line = Number(h[1]);
      hunk = { line: Math.max(line, 1), added: 0, removed: 0, text: [] };
      cur.hunks.push(hunk);
      continue;
    }
    if (!hunk) continue;
    if (l.startsWith("+")) {
      cur.added.push({ line, text: l.slice(1) });
      hunk.added++;
      hunk.text.push(l.slice(1));
      line++;
    } else if (l.startsWith("-")) {
      cur.removed.push({ text: l.slice(1) });
      hunk.removed++;
    }
  }
  return files;
}

function listFiles(root, dir) {
  const abs = join(root, dir);
  if (!existsSync(abs)) return [];
  const out = [];
  for (const name of readdirSync(abs).sort()) {
    const rel = `${dir}/${name}`;
    if (statSync(join(root, rel)).isDirectory()) out.push(...listFiles(root, rel));
    else out.push(rel);
  }
  return out;
}

// A gitlink (mode 160000) in the parent diff is one opaque line: the files
// that changed inside the submodule never reach the page. Expands each one
// into its own `--numstat`/`-U0` between the two gitlink commits — the
// submodule's working tree never enters: the committed pointer is what
// merges. Whatever cannot be read is a gap in `missing`, by relative path only
// (the .gitmodules URL may carry credentials), and the gitlink line stays.
// Nested submodules are not expanded: their gitlink shows up prefixed.
// Returns prefixed path → where to read its text.
function expandSubmodules({ root, git, base, files, status, lines, missing }) {
  const subs = new Map();
  // The index, not the working tree: in the working-tree view a gitlink is the
  // submodule's checked-out HEAD, which hides a committed pointer it lags.
  const raw = git.out(["diff", "--cached", "--raw", "--no-renames", "--no-abbrev", base]) ?? "";
  for (const row of raw.split("\n").filter(Boolean)) {
    const m = row.match(/^:(\d{6}) (\d{6}) ([0-9a-f]{40}) ([0-9a-f]{40}) \S+\t(.+)$/);
    // Only gitlink → gitlink or a new gitlink: a removed submodule keeps its line.
    if (!m || m[2] !== "160000" || !["160000", "000000"].includes(m[1])) continue;
    const path = m[5];
    const old = m[1] === "000000" ? EMPTY_TREE : m[3];
    const neu = m[4];
    const gap = (why) => {
      missing.push(`submodule ${path}: ${why} — its files are not on the page`);
      if (!files.some((f) => f.path === path)) {
        files.push({ path, added: 1, removed: m[1] === "000000" ? 0 : 1, binary: false });
        status.set(path, m[1] === "000000" ? "A" : "M");
      }
    };
    const abs = join(root, path);
    // An empty dir resolves to the PARENT repo: never diff that as the fork.
    let own = false;
    try {
      const top = gitIn(abs).out(["rev-parse", "--show-toplevel"]);
      own = !!top && realpathSync(top) === realpathSync(abs);
    } catch {
      own = false;
    }
    if (!own) {
      gap("not initialized");
      continue;
    }
    // A gitlink commit missing from the submodule's object store fails these.
    const sub = gitIn(abs);
    const numstat = sub.out(["diff", "--numstat", "--no-renames", old, neu]);
    const names = sub.out(["diff", "--name-status", "--no-renames", old, neu]);
    const u0 = sub.raw([
      "diff",
      "-U0",
      "--no-color",
      "--no-renames",
      "--no-ext-diff",
      `--src-prefix=a/${path}/`,
      `--dst-prefix=b/${path}/`,
      old,
      neu,
    ]);
    if (numstat === null || names === null || u0 === null) {
      gap("commit missing from its object store, or git diff failed inside it");
      continue;
    }
    const at = files.findIndex((f) => f.path === path);
    if (at !== -1) files.splice(at, 1);
    status.delete(path);
    lines.delete(path);
    for (const line of numstat.split("\n").filter(Boolean)) {
      const [added, removed, rel] = line.split("\t");
      files.push({
        path: `${path}/${rel}`,
        added: added === "-" ? null : Number(added),
        removed: removed === "-" ? null : Number(removed),
        binary: added === "-",
      });
      subs.set(`${path}/${rel}`, { sub, sha: neu, rel });
    }
    for (const line of names.split("\n").filter(Boolean)) {
      const [s, rel] = line.split("\t");
      status.set(`${path}/${rel}`, s[0]);
    }
    for (const [p, diff] of parseDiff(u0)) lines.set(p, diff);
  }
  // A pointer moved in the working tree but never staged is not what merges,
  // and the index has no row for it: a gap, never silence. A submodule's own
  // uncommitted edits leave its HEAD where it was, so they are no move:
  // `--ignore-submodules=dirty` keeps a row only when the HEAD itself moved.
  const staged = new Set(
    raw
      .split("\n")
      .map((row) => row.split("\t")[1])
      .filter(Boolean)
  );
  const worktree = git.out(["diff", "--raw", "--no-renames", "--no-abbrev", "--ignore-submodules=dirty", base]) ?? "";
  for (const row of worktree.split("\n").filter(Boolean)) {
    const m = row.match(/^:\d{6} (\d{6}) \S+ \S+ \S+\t(.+)$/);
    if (!m || m[1] !== "160000" || staged.has(m[2])) continue;
    missing.push(`submodule ${m[2]}: pointer changed but not staged — its files are not on the page`);
  }
  return subs;
}

// ------------------------------------------------------------------ collect
// A "no data" section keeps its AC-11 reason after the "no data — " mark.
function tokensOf(doc) {
  const t = parseSection(doc);
  if (!t.unavailable || t.unavailable === "section missing" || t.unavailable === "section unreadable") return t;
  return { unavailable: `no data — ${t.unavailable}` };
}

export function collectFacts({ cwd = process.cwd(), docFlag = null, baseFlag = null, stateFlag = null } = {}) {
  const root = findRoot(cwd);
  const missing = [];
  const git = gitIn(root);
  const registry = loadPackages(root).entries;
  const isProduct = isProductIn(registry);

  // -------------------------------------------------------------- item state
  // After `finish` the state lives in the archive: the caller names it
  // (`--state`), so the verdict stays the one of the published page — the
  // bail, the gate rounds and the spec approval are all in there (AC-15 e/f).
  // A live item always wins.
  const state = readState(root) ?? archivedState(root, stateFlag);
  if (!state) missing.push("no active item in .claude/state (run from the item's worktree)");

  const docPath = docFlag || state?.artifacts?.doc || null;
  const docAbs = docPath ? join(root, docPath) : null;
  let doc = "";
  if (docAbs && existsSync(docAbs)) doc = readFileSync(docAbs, "utf8");
  else missing.push(docPath ? `item doc not found: ${docPath}` : "no item doc path");

  // ------------------------------------------------------------------ the diff
  // The base is what the branch will merge back into, not the round snapshot:
  // the summary describes the whole item, while gate-diff describes one round.
  // `baseRef` is the name the page shows; `baseGit` is what git resolves. The
  // default base goes through `refs/heads/`: a stale tag of the same name wins
  // the short name and drags already-merged work into the diff. An explicit
  // --base is the caller's choice and is used as given.
  // A /hotfix that recorded its own base (the user's answer, state.mjs › itemBase) is diffed against
  // that base alone: falling back to another branch would put its commits on the page.
  let cfg = null;
  try {
    cfg = loadConfig(root);
  } catch {
    /* an unreadable config: the default base */
  }
  const ownBase = state?.base != null && !itemBaseProblem(state, cfg) ? state.base : null;
  const candidates = ownBase ? [ownBase] : ["development", "main"];
  const baseRef = baseFlag || candidates.find((r) => git.out(["rev-parse", "--verify", `refs/heads/${r}`]));
  const baseGit = baseFlag || (baseRef ? `refs/heads/${baseRef}` : null);
  const base = baseGit ? git.out(["merge-base", "HEAD", baseGit]) : null;
  if (!base) missing.push(ownBase ? `no diff base ('${ownBase}', the item's base, does not resolve)` : "no diff base (neither 'development' nor 'main' resolves)");

  const files = [];
  const status = new Map(); // path → A | M | D | untracked
  let lines = new Map();
  if (base) {
    // `git diff <base>` (no `...`) includes the working tree, so an item is
    // summarised correctly before it is committed — which is when the docs
    // stage actually runs.
    // --no-renames everywhere: a rename would come back as `dir/{a => b}` here
    // and as two paths below, and the file would fall between them (F4).
    const numstat = git.out(["diff", "--numstat", "--no-renames", base]) ?? "";
    for (const line of numstat.split("\n").filter(Boolean)) {
      const [added, removed, path] = line.split("\t");
      files.push({
        path,
        added: added === "-" ? null : Number(added),
        removed: removed === "-" ? null : Number(removed),
        binary: added === "-",
      });
    }
    for (const line of (git.out(["diff", "--name-status", "--no-renames", base]) ?? "").split("\n").filter(Boolean)) {
      const [s, path] = line.split("\t");
      status.set(path, s[0]);
    }
    const untracked = (git.out(["ls-files", "--others", "--exclude-standard"]) ?? "").split("\n").filter(Boolean);
    for (const path of untracked) {
      files.push({ path, added: null, removed: null, untracked: true });
      status.set(path, "untracked");
    }
    lines = parseDiff(git.raw(["diff", "-U0", "--no-color", "--no-renames", "--no-ext-diff", base]));
    for (const path of untracked) {
      if (!CODE.test(path) && !/\.sql$/.test(path)) continue;
      const text = readText(root, path);
      if (text === null) continue;
      const body = text.replace(/\n$/, "").split("\n");
      const added = body.map((t, i) => ({ line: i + 1, text: t }));
      lines.set(path, { added, removed: [], hunks: [{ line: 1, added: added.length, removed: 0, text: body }] });
    }
  }
  const subFiles = base ? expandSubmodules({ root, git, base, files, status, lines, missing }) : new Map();
  // A file inside a submodule is read from its gitlink commit, never from disk.
  const readItem = (p) => {
    const s = subFiles.get(p);
    if (!s) return readText(root, p);
    const text = s.sub.raw(["show", `${s.sha}:${s.rel}`]);
    return text === null || text.includes("\0") ? null : text;
  };
  const diffOf = (p) => lines.get(p) ?? { added: [], removed: [], hunks: [] };

  const paths = files.map((f) => f.path);
  const packages = [
    ...packagesTouched(paths, registry),
    ...AREAS.filter(([, re]) => paths.some((f) => re.test(f))).map(([name]) => name),
  ];
  // A registry that does not close is a gap on the page (fix hooks-package-contracts).
  missing.push(...registryProblems(root, paths));
  const testFiles = files.filter((f) => isTest(f.path)).map((f) => f.path);
  const sourceFiles = files.filter((f) => !isTest(f.path) && !/^docs\//.test(f.path)).map((f) => f.path);
  const live = (p) => status.get(p) !== "D";

  // -------------------------------------------------------------- doc sections
  // One tolerant pass over the doc: the three templates (feature/fix/hotfix) do
  // not share headings, so anchoring on the markers they DO share keeps the same
  // collector honest for all of them.
  const section = (title) => docSection(doc, title);
  function bullets(text) {
    if (!text) return [];
    return text
      .split("\n")
      .filter((l) => /^\s*[-*]\s+/.test(l))
      .map((l) => l.replace(/^\s*[-*]\s+/, "").trim())
      .filter((l) => l && !NONE_BULLET.test(l));
  }

  // `**AC-7**`, `**AC-7b**` and the titled `**AC-7 — Title.** body` (F7).
  const acs = [];
  for (const m of doc.matchAll(/^\s*-\s*\[( |x|X)\]\s*\*\*(AC-\d+[a-z]?)\b([^*]*)\*\*\s*[—-]?\s*(.*)$/gm)) {
    const title = m[3].replace(/^\s*[—-]\s*/, "").trim();
    acs.push({
      id: m[2],
      done: m[1].toLowerCase() === "x",
      text: [title, m[4].trim()].filter(Boolean).join(" "),
      // The AC's own line only: the regex's `\s*` can run into the next line
      // when nothing follows `**AC-n**`, and a marker there is not this AC's.
      proof: m[0].replace(/^\s*\n/, "").split("\n")[0].includes(GATE_PROOF_MARKER) ? "gate" : null,
    });
  }
  if (!acs.length && state?.type === "feature") missing.push("no AC-n lines in the doc");
  // `## Rules`: an invariant `R-n` is held like an AC — a test must name it.
  const rules = [...(section(L("heading.rules")) ?? "").matchAll(/^\s*[-*]\s*\*\*(R-\d+)\*\*\s*[—-]?\s*(.*)$/gm)].map((m) => ({
    id: m[1],
    text: m[2].trim(),
    proof: null,
  }));

  // What the example tables say, read by spec-rows — the one parser of them.
  // A reader that fails is a gap, never an empty answer taken as clean.
  const fromSpec = (name, fallback) => {
    if (!doc) return fallback;
    try {
      return specRows[name](doc);
    } catch (e) {
      missing.push(`spec-rows ${name}: ${e.message}`);
      return fallback;
    }
  };
  const contestedRows = fromSpec("contestedRows", []);
  // An old item (no `flow`) was never asked for tables: nothing to count.
  const noTableAcs = state?.flow === 2 ? fromSpec("noTableAcs", []) : [];
  const approved = state?.specApproved ?? null;
  const specDrift = {
    rows: approved?.fingerprint ? fromSpec("rowsFingerprint", null) !== approved.fingerprint || !screensHold(root, doc, approved) : false,
    interface: approved?.interface ? fromSpec("interfaceFingerprint", null) !== approved.interface : false,
  };

  const roundRows = [];
  for (const line of doc.split("\n")) {
    // Table rows of `Gate rounds`: 6 columns, first one a round number.
    // Split on unescaped pipes only: `a \|\| b` inside a cell is one cell (F6).
    const cells = line.trim().startsWith("|")
      ? line
          .trim()
          .split(/(?<!\\)\|/)
          .slice(1, -1)
          .map((c) => c.replace(/\\\|/g, "|").trim())
      : null;
    if (!cells || cells.length !== 6) continue;
    if (!/^\d+$/.test(cells[0])) continue;
    if (/^<.*>$/.test(cells[1])) continue; // untouched template placeholder
    const [round, finding, lens, category, redTest, result] = cells;
    roundRows.push({ round: Number(round), finding, lens, category, redTest, result });
  }

  function firstMatch(re, label) {
    const m = doc.match(re);
    if (m) return m[1].trim();
    if (label) missing.push(label);
    return null;
  }
  const equivalent = bullets(section(L("heading.equivMutants")));
  // Docs write `Result: **PASS** (validator)` far more often than the bare
  // form; the bold markup must not hide the verdict — the decision reads it.
  // The template's own `<PASS/FAIL>` is no verdict at all.
  // Read from `## Validation` first: the spec above it quotes these labels in
  // prose and examples, and the first match in the doc was that text (F1, F9).
  const validation = section(L("heading.validation"));
  // When the section exists it is the only source: prose above it is never a
  // fallback for a label the section writes in another form (F11).
  const fromValidation = (re) =>
    validation !== null ? (validation.match(re)?.[1]?.trim() ?? null) : firstMatch(re);
  // `Result: X` and the bold-label `**Result**: X` alike.
  const verdictRaw = fromValidation(new RegExp(`${reEsc(L("label.result"))}\\**:\\s*\\**\\s*([^·*\\n]+)`, "i"));
  const verdict = verdictRaw && !/^<.*>$/.test(verdictRaw) ? verdictRaw : null;
  // retire-lane-llm-speedup AC-13: an empty plan jumped to docs and no gate ran: no verdict is owed.
  if (!verdict && !(state?.type === "retire" && state.retireEmpty)) missing.push(`gate verdict (\`${L("label.result")}:\`) not in the doc`);
  const rounds = state?.gate?.round ?? 0;
  const roundCap = capFor(state?.type);
  const gate = {
    tier: fromValidation(new RegExp(`${L("label.gateTierRe")}:\\s*([^*·\\n]+)`, "i")),
    scope: fromValidation(new RegExp(`${reEsc(L("label.scope"))}:\\s*\\**\\s*([^·*\\n]+)`, "i")),
    verdict,
    rounds,
    roundCap,
    // The cap was reached: said by the verdict, or the last round did not pass.
    capReached: /^ROUND CAP/i.test(verdict ?? "") || (rounds > 0 && rounds >= roundCap && !/^PASS\b/i.test(verdict ?? "")),
    // gate-convergence-v2 AC-10/11/13: escapes the page must show.
    retries: state?.gate?.retries ?? [],
    premutateWaivers: state?.gate?.premutateWaivers ?? [],
    preflightWaived: state?.gate?.preflightWaived ?? null,
    // feature mutate-only-what-changed AC-12: whether the last premutate proved
    // the whole window or carried part of it (the page's carry line).
    premutateCarry: premutateCarry(state?.gate?.premutate),
    // fix gate-mutate-go-no-mutable-sites: what the last premutate could not
    // mutate, apart — `noMutants` (nothing to mutate: neutral) and `unreached`
    // (mutable code the mutation tool never ran on: an exit-2 error).
    premutateReach: premutateReach(state?.gate?.premutate),
    // feature token-diet AC-20: the lenses the round-1 fold kept off the panel.
    folded: foldedLenses(state?.gate?.fold),
    rows: roundRows,
    weakenedTests: bullets(section(L("heading.testsChanged"))),
    equivalentMutants: equivalent,
  };

  const outcomeText =
    section(L("heading.outcome")) || section(L("heading.prevention")) || section(L("heading.impact"));
  const e2eLine = firstMatch(labelRe(reEsc(L("label.e2eCoverage"))));
  if (!e2eLine && state?.type === "feature") missing.push(`no \`**${L("label.e2eCoverage")}:**\` line in the doc`);
  const deferred = (() => {
    const m = doc.match(new RegExp(`\\*\\*${reEsc(L("label.deferredWork"))}\\*\\*[^:]*:\\s*(.+(?:\\n\\s*[-*]\\s+.+)*)`));
    if (m) return [m[1].split("\n")[0].trim(), ...bullets(m[1])].filter(Boolean);
    return bullets(section(L("heading.deferred")));
  })();

  // The published pages themselves: `wf` refuses to leave specs (pause mode) or
  // to finish without these links, so the collector reports whether they are
  // already there — a re-run republishes to the same URL instead of orphaning it.
  const linkUnder = (key) => new RegExp(`^##\\s+${reEsc(L(key))}[\\s\\S]*?(https:\\/\\/claude\\.ai\\/\\S+)`, "m");
  // Recorded in the item state (`wf page`); the doc's old heading for an item from before.
  const recordedPage = (kind) => (isPageUrl(state?.pages?.[kind]) ? state.pages[kind] : null);
  const publishedUrl = recordedPage("summary") ?? firstMatch(linkUnder("heading.publishedSummary"));
  const specUrl = recordedPage("spec") ?? firstMatch(linkUnder("heading.publishedSpec"));

  // What the specs-stage page shows. Kept in the same collector so the two pages
  // never disagree about the item: one parse, one set of facts, two renderings.
  const specs = {
    objective: firstMatch(labelRe(L("label.goalValueRe"))),
    scope: firstMatch(labelRe(reEsc(L("label.scope")))),
    openQuestions: bullets(
      (doc.match(new RegExp(`\\*\\*${L("label.premisesOpenRe")}\\*\\*[^\\n]*\\n([\\s\\S]*?)(?=\\n\\*\\*|\\n#{2,3}\\s|$)`)) ||
        [])[1] ?? null
    ),
    contradictions: firstMatch(labelRe(L("label.contradictionsRe"))),
    problem: firstMatch(labelRe(reEsc(L("label.observed")))),
    url: specUrl,
  };

  // ------------------------------------------------- evidence per AC (AC-7)
  // `\bAC-1\b` never matches `AC-10`. A mention is evidence only in a comment
  // or in a test/describe title — fixtures quote AC lines as plain strings and
  // pin nothing. The test name is the `it(`/`test(` title on the mention's line
  // or within the next 5 lines (a comment above a test).
  const evidenceFiles = [...new Set([...testFiles.filter(isTestCode).filter(live), ...(state?.artifacts?.tests ?? [])])]
    .filter((p) => isTestCode(p))
    .sort();
  const testTexts = evidenceFiles.map((p) => [p, readItem(p)]).filter(([, t]) => t !== null);
  const TITLE = /\b(?:it|test)(?:\.(?:each\s*\([^)]*\)|only|skip|todo|concurrent))?\s*\(\s*(['"`])((?:\\.|(?!\1).)*)\1/;
  const TITLED = /\b(?:it|test|describe|context|suite)(?:\.(?:each\s*\([^)]*\)|only|skip|todo|concurrent))?\s*\(\s*(['"`])((?:\\.|(?!\1).)*)\1/;
  // Go: `func TestX(` (no receiver) names a test, and `x.Run("title", …)` with
  // the literal on the `.Run(` line is a subtest title. `t.Errorf("AC-n …")`
  // is a failure message, not a title.
  const GO_FUNC = /^func (Test\w*)\s*\(/;
  const GO_RUN = /\b\w+\.Run\(\s*(?:"((?:\\.|[^"\\])*)"|`([^`]*)`)/;
  const goRun = (l) => {
    const m = l.match(GO_RUN);
    return m ? (m[1] ?? m[2]) : null;
  };
  // Prettier moves the title of `it.each([...])(` to a line of its own: a lone
  // literal whose previous non-blank line ends in `)(`, where the `(` matching
  // that `)` is an it/test/describe `.each(` — found by parenthesis balance,
  // so a table of any length (up to EACH_REACH lines) is crossed. A literal
  // inside the table is not a title.
  const LONE = /^\s*(['"`])((?:\\.|(?!\1).)*)\1\s*,?\s*$/;
  // A typed table (`it.each<Kind>(`, `it.each<[string, () => X<Y>]>(`) keeps
  // its generic between `.each` and the `(`.
  const EACH_OPENER = /\b(?:it|test|describe)(?:\.\w+)*\.each\s*(?:<.*>)?\s*$/;
  const EACH_REACH = 200;
  const eachTitle = (ls, i) => {
    const m = ls[i].match(LONE);
    if (!m) return null;
    let k = i - 1;
    while (k >= 0 && !ls[k].trim()) k--;
    if (k < 0) return null;
    const closer = ls[k].trimEnd();
    if (!closer.endsWith(")(")) return null;
    let depth = 0;
    for (let r = k; r >= Math.max(0, k - EACH_REACH); r--) {
      const l = r === k ? closer.slice(0, -1) : ls[r];
      for (let c = l.length - 1; c >= 0; c--) {
        if (l[c] === ")") depth++;
        else if (l[c] === "(" && --depth === 0) return EACH_OPENER.test(l.slice(0, c)) ? m[2] : null;
      }
    }
    return null;
  };
  const isComment = (l) => /^\s*(\/\/|\/\*|\*)/.test(l);
  // Test-redundancy-reduce AC-14: in a test file that already existed at the
  // merge-base only a mention that carries the item's slug (`<slug> AC-n`) is
  // evidence; a bare id there belongs to an older item.
  const existingTests = existingTestFiles({ root, base });
  const slugOfItem = String(state?.slug ?? "");
  const acEvidence = [...acs, ...rules].map((ac) => {
    const re = new RegExp(`\\b${ac.id}\\b`);
    // The title a line gives the AC, or `undefined` when the line does not
    // name it; `null` = named by a comment, title looked up below.
    const titleOf = (ls, i, go) => {
      const l = ls[i];
      const own = go ? goRun(l) : eachTitle(ls, i);
      if (own !== null && re.test(own)) return own;
      if (isComment(l) && re.test(l)) return null;
      if (!go && re.test(l.match(TITLED)?.[2] ?? "")) return null;
      return undefined;
    };
    const tests = [];
    for (const [file, text] of testTexts) {
      const go = file.endsWith(".go");
      const ls = text.split("\n");
      ls.forEach((_, i) => {
        let name = titleOf(ls, i, go);
        if (name === undefined) return;
        if (existingTests.has(file) && !itemIdsIn(ls[i], { slug: slugOfItem, existing: true }).includes(ac.id)) return;
        for (let j = i; j < Math.min(ls.length, i + 6) && name === null; j++) {
          const m = ls[j].match(go ? GO_FUNC : TITLE);
          if (m) name = go ? m[1] : m[2];
        }
        tests.push({ file, line: i + 1, name });
      });
    }
    return { id: ac.id, text: ac.text, tests, verified: tests.length > 0, proof: ac.proof };
  });

  // --------------------------------------------------------- integrity (AC-8)
  const focusSkips = [];
  for (const p of testFiles.filter(isTestCode)) {
    const markers = p.endsWith(".go") ? GO_FOCUS : FOCUS;
    for (const { line, text } of diffOf(p).added) {
      const hit = markers.find(([, re]) => re.test(text));
      if (hit) focusSkips.push({ file: p, line, kind: hit[0], text: text.trim() });
    }
  }
  const justifiedTokens = new Set(
    [...(section(L("heading.equivMutants")) ?? "").matchAll(/`([^`]+)`/g)].map((m) => m[1].trim())
  );
  let mutation = null;
  // gate-convergence-v2 AC-9: an arid survivor (log call, @Api* text) is
  // not a missing justification — the gate itself does not count it.
  const sourceText = new Map();
  // With the mutant's column, as gate-mutate calls it: one ruler (round 2).
  // pipeline-examples-autonomy AC-42: a survivor weighs by its file's risk
  // axis, read from the content on disk — the rule gate-mutate applies.
  const readFile = fileReader(root);
  const contentRes = contentTags(root);
  const onAxis = new Map();
  const riskAt = (path) => {
    if (!onAxis.has(path)) {
      const rel = path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;
      onAxis.set(path, riskAxes([rel], readFile, registry).length > 0);
    }
    return onAxis.get(path);
  };
  const aridAt = (path, line, column) => {
    if (line == null) return false;
    if (!sourceText.has(path)) {
      const abs = path.startsWith("/") ? path : join(root, path);
      sourceText.set(path, existsSync(abs) ? readFileSync(abs, "utf8") : null);
    }
    const text = sourceText.get(path);
    return text !== null && isAridLine(text, line, column);
  };
  for (const { id: pkg } of registry) {
    const rel = `${pkg}/${MUTATION_REPORT}`;
    const abs = join(root, rel);
    if (!existsSync(abs)) continue;
    let report;
    try {
      report = JSON.parse(readFileSync(abs, "utf8"));
    } catch {
      missing.push(`unreadable mutation report: ${rel}`);
      continue;
    }
    const m = { killed: 0, survived: 0, noCoverage: 0, timeout: 0, phantoms: 0, survivors: [] };
    for (const [file, data] of Object.entries(report?.files ?? {})) {
      const path = file.startsWith("/") ? file : `${pkg}/${file}`;
      for (const mu of data.mutants ?? []) {
        // A phantom (Survived with no test run) proves nothing either way:
        // not a survivor, but a gap in the facts (fix gate-mutate-phantom-rerun).
        if (mu.status === "Survived" && mu.testsCompleted === 0) {
          m.phantoms++;
          continue;
        }
        if (KILLED.has(mu.status)) m.killed++;
        else if (mu.status === "Timeout") m.timeout++;
        else if (mu.status === "NoCoverage") m.noCoverage++;
        else m.survived++;
        if (KILLED.has(mu.status) || mu.status === "Timeout") continue;
        const line = mu.location?.start?.line ?? null;
        m.survivors.push({
          file: path,
          line,
          status: mu.status,
          mutator: mu.mutatorName ?? null,
          replacement: mu.replacement ?? null,
          justified: justifiedTokens.has(`${path}:${line}`),
          arid: aridAt(path, line, mu.location?.start?.column ?? null),
          risk: riskAt(path),
        });
      }
    }
    if (m.phantoms) missing.push(`${m.phantoms} phantom mutant(s) (Survived with no test run) in ${rel}`);
    const dead = m.killed + m.timeout;
    m.scoreCovered = dead + m.survived ? dead / (dead + m.survived) : null;
    m.scoreTotal = dead + m.survived + m.noCoverage ? dead / (dead + m.survived + m.noCoverage) : null;
    m.reportDate = statSync(abs).mtime.toISOString();
    m.survivors.sort((a, b) => a.file.localeCompare(b.file) || (a.line ?? 0) - (b.line ?? 0));
    // AC-58 / AC-60: what gate-mutate recorded beside the report — the draw
    // (the report then holds a SAMPLE of the no-axis lines, not all of them).
    // A draw without its score says nothing and is left out.
    const draw = sideFile(join(root, pkg, SAMPLE_FILE));
    const drawn = draw && draw.sampled > 0 && draw.population > 0 && Number.isFinite(draw.score) && Number.isFinite(draw.margin);
    if (drawn) {
      m.sampling = { population: draw.population, sampled: draw.sampled, mutants: draw.mutants, killed: draw.killed, score: draw.score, margin: draw.margin };
    }
    (mutation ??= {})[pkg] = m;
  }
  // AC-58: the live mutants outside a risk axis, by `path:line` — the sample's
  // (or the whole run's), none twice.
  // `liveWarningMutants` counts the MUTANTS behind those lines (AC-58.i).
  const liveWarnings = [];
  let liveWarningMutants = 0;
  for (const m of Object.values(mutation ?? {})) {
    for (const s of m.survivors.filter((x) => x.risk === false)) {
      if (s.justified || s.arid) continue;
      const at = `${s.file}:${s.line}`;
      liveWarningMutants++;
      if (!liveWarnings.includes(at)) liveWarnings.push(at);
    }
  }
  // AC-38: weakened tests counted here, never recalled — what differs between
  // the lock photograph and the tree now, plus every unlock on record.
  // Fix gate-followups (AC-13): under gate-diff's base rule, with the lock's
  // fork point (`testLock.base`) at the origin and the fork point of now at the
  // destination — a test only a merge of `development` changed is not the item's.
  // The heads (the lock's `testLock.head`, HEAD now) let the branch reflog
  // name the item's own commits (gate round 2).
  const testLock = testLockFacts(root);
  let weakHits = [];
  if (state?.testLock?.snapshot) {
    try {
      const heads = { fromHead: state.testLock.head ?? null, toHead: headNow(root) };
      const from = windowFrom(root, state.testLock.snapshot, state.testLock.base ?? null, forkBase(root), heads).from;
      weakHits = weakenedHits(root, from, snapshotTree(root));
    } catch (e) {
      missing.push(`weakened tests not computed: ${e.message}`);
    }
  }
  // Fix a1-a2-follow-ups (AC-4): the locked tests the spec removed — every
  // `specRemovals(doc)` path in `testLock.files` that is absent from disk.
  // Recomputed on every read, never recorded: a file put back is a test
  // nothing removed. One entry per path (its first bullet).
  const lockedFiles = Array.isArray(state?.testLock?.files) ? state.testLock.files : [];
  const removedTests = [];
  for (const r of specRemovals(doc))
    if (lockedFiles.includes(r.path) && !existsSync(join(root, r.path)) && !removedTests.some((x) => x.path === r.path))
      removedTests.push(r);
  const integrity = {
    weakenedTests: gate.weakenedTests,
    weakening: {
      applies: weakHits.length > 0 || testLock.unlocks.length > 0,
      hits: weakHits.length,
      files: [...new Set(weakHits.map((h) => h.path))].sort(),
      unlocked: testLock.unlocks,
    },
    focusSkips,
    mutation,
    liveWarnings,
    liveWarningMutants,
    escapes: { specPageWaived: state?.specPageWaived ?? null },
  };

  // --------------------------------------------------- prose of the page (AC-18)
  const visualText = section(L("heading.visualProof"));
  const visualBullets = proseBullets(visualText);
  const images = [];
  let declared = null;
  // Only `isProofImageUrl` images are proof: the page renders nothing else,
  // and the decision must count exactly what the page shows (A1).
  for (const b of visualBullets) {
    const imgs = [...b.matchAll(/!\[([^\]]*)\]\((\S+?)\)/g)];
    if (!imgs.length) {
      declared ??= b;
      continue;
    }
    for (const m of imgs) {
      if (isProofImageUrl(m[2])) images.push({ caption: m[1].trim(), url: m[2] });
      else missing.push(`image in ## ${L("heading.visualProof")} is not https nor an Artifact asset (/_blob/<id>): ${m[2]}`);
    }
  }
  const reversal = section(L("heading.rollback"));
  // Bullets or paragraphs of a warning section; a placeholder is no answer,
  // `_(none)_` included.
  const warnItems = (text) =>
    (text ?? "")
      .split("\n")
      .map((l) => l.replace(/^\s*[-*]\s+/, "").trim())
      .filter((l) => !isPlaceholder(l));
  const prose = {
    summary: summaryText(doc),
    changed: proseBullets(section(L("heading.whatChanged"))),
    findings: proseBullets(section(FINDINGS_SECTION)),
    capWarnings: warnItems(section(CAP_SECTION)),
    weakenedTests: warnItems(section(WEAKENED_TESTS_SECTION)),
    visual: { images, declared },
    premortem: proseBullets(section(L("heading.preMortem"))).map((b) => {
      const i = b.indexOf("→");
      if (i === -1) return { cause: b, signal: null };
      const signal = b.slice(i + 1).trim();
      return { cause: b.slice(0, i).trim(), signal: isPlaceholder(signal) ? null : signal };
    }),
    rollback: { signal: labeled(reversal, L("label.signal")), threshold: labeled(reversal, L("label.threshold")) },
    notTested: proseBullets(section(L("heading.notTested"))).filter((b) => !NONE_BULLET.test(b)),
    decisions: proseBullets(section(L("heading.decisions"))).map((b) => {
      const [decision, why = null, consequence = null] = b.split(/\s+—\s+/);
      return { decision, why, consequence };
    }),
  };
  if (doc) {
    for (const m of missingProse(doc)) {
      missing.push(m === SUMMARY_TOO_LONG ? `${m} has ${prose.summary.length}` : `${m} is empty in the doc`);
    }
  }

  // -------------------------------------------------------- doubts (AC-9)
  const notReproduced = roundRows.filter((r) => new RegExp(L("rounds.notReproducedRe"), "i").test(r.result));
  const refuted = roundRows.filter(
    (r) => !notReproduced.includes(r) && (new RegExp(L("rounds.refutedRe"), "i").test(r.result) || r.category.trim() === "E")
  );
  const doubts = { refuted, notReproduced, notTested: prose.notTested };

  // ------------------------------------------------ risk and rollback (AC-10/11)
  const tagFiles = new Map();
  const tagOf = (p) => {
    const tags = new Set(PATH_TAGS.filter(([, re]) => re.test(p)).map(([t]) => t));
    if (isProduct(p) && !isTest(p)) {
      const added = diffOf(p).added.map((a) => a.text);
      for (const [t, re] of contentRes) if (added.some((l) => re.test(l))) tags.add(t);
    }
    return tags;
  };
  const fileTags = new Map();
  for (const f of files) {
    if (isTest(f.path) || /^docs\//.test(f.path)) continue;
    const tags = tagOf(f.path);
    fileTags.set(f.path, tags);
    for (const t of tags) tagFiles.set(t, [...(tagFiles.get(t) ?? []), f.path]);
  }
  const risk = {
    tags: Object.keys(RISK_WEIGHT)
      .filter((t) => tagFiles.has(t))
      .map((t) => ({ tag: t, files: [...new Set(tagFiles.get(t))].sort() })),
    migrations: files
      .filter((f) => /(^|\/)migrations\/.*\.sql$/.test(f.path) && live(f.path))
      .map((f) => {
        const statements = (readItem(f.path) ?? "")
          .split(";")
          .map((s) => s.replace(/\s+/g, " ").trim())
          .filter((s) => s && IRREVERSIBLE.some((re) => re.test(s)));
        return { path: f.path, irreversible: statements.length > 0, statements };
      })
      .sort((a, b) => a.path.localeCompare(b.path)),
  };

  // ------------------------------------------------ reading guide (AC-14)
  const hunks = [];
  for (const f of files) {
    if (!isCode(f.path) || !live(f.path)) continue;
    for (const h of diffOf(f.path).hunks) {
      const tags = new Set(fileTags.get(f.path) ?? []);
      if (isProduct(f.path)) for (const [t, re] of contentRes) if (h.text.some((l) => re.test(l))) tags.add(t);
      const score = [...tags].reduce((n, t) => n + (RISK_WEIGHT[t] ?? 0), 0);
      hunks.push({ file: f.path, line: h.line, tags: [...tags].sort(), added: h.added, removed: h.removed, score });
    }
  }
  hunks.sort(
    (a, b) =>
      b.score - a.score || b.added + b.removed - (a.added + a.removed) || a.file.localeCompare(b.file) || a.line - b.line
  );
  const readingGuide = hunks.slice(0, 5).map(({ score, ...h }) => h);

  // ---------------------------------------------------- visual proof (AC-15)
  const visual = {
    frontendTouched: files.some((f) => entryOf(f.path, registry)?.visualProof === true),
    candidates: state?.item
      ? listFiles(root, `e2e/evidence/${state.item}`).filter((p) => /\.png$/i.test(p))
      : [],
  };

  // The optional prose sections: `_(none)_` is an answer, a `<…>` placeholder
  // or a missing heading is not. Visual proof only matters when frontend moved.
  const answered = (t) =>
    t !== null &&
    t
      .split("\n")
      .filter((l) => /^\s*[-*]\s+/.test(l))
      .some((l) => !/^<[^]*>$/.test(l.replace(/^\s*[-*]\s+/, "").trim()));
  if (doc) {
    for (const s of ["heading.notTested", "heading.decisions", ...(visual.frontendTouched ? ["heading.visualProof"] : [])].map((k) => L(k))) {
      if (!answered(section(s))) missing.push(`## ${s} is empty in the doc`);
    }
  }

  // ------------------------------------------------------------ deltas (AC-16)
  const tests = testFiles.filter(isTestCode);
  const count = (arr) => arr.filter((l) => TEST_CASE.test(l.text)).length;
  const deltas = {
    testFilesAdded: tests.filter((p) => ["A", "untracked"].includes(status.get(p))).length,
    testFilesChanged: tests.filter((p) => status.get(p) === "M").length,
    testCasesAdded: tests.reduce((n, p) => n + count(diffOf(p).added), 0),
    testCasesRemoved: tests.reduce((n, p) => n + count(diffOf(p).removed), 0),
  };

  // ------------------------------------------------------------- stamp (AC-17)
  // "Merged" needs the item's work to be committed AND inside the base. A clean
  // or dirty HEAD sitting on the base tip has merged nothing — that is the
  // normal state of the docs stage (F3). A fast-forward merge also lands HEAD
  // on the tip; it reads "not merged", the safe side of the error.
  const dirty = (git.out(["status", "--porcelain"]) ?? "") !== "";
  const headFull = git.out(["rev-parse", "HEAD"]);
  const baseTip = baseGit ? git.out(["rev-parse", baseGit]) : null;
  const stamp = {
    // Not `--abbrev-ref`: a same-named tag turns it into `heads/<name>`.
    // Detached → empty → "HEAD", the value the stamp always showed.
    branch: git.out(["branch", "--show-current"]) || "HEAD",
    head: git.out(["rev-parse", "--short", "HEAD"]),
    dirty,
    generatedAt: new Date().toISOString(),
    merged:
      !dirty && !!baseTip && headFull !== baseTip && git.ok(["merge-base", "--is-ancestor", "HEAD", baseGit]),
  };

  // defect-origin-trace AC-7: the `## Origin` section as facts, and the raw text of the kind label.
  const originParsed = parseOrigin(doc);
  const originFinal = finalOrigin(originParsed.entries);
  const origin = {
    final: originFinal.final,
    divergences: originFinal.divergences,
    problems: originParsed.present ? originProblems(doc, { ...originContext({ cwd: root }), selfSlug: state?.slug }) : [],
  };
  const kind = new RegExp(`^(?:- )?\\*\\*${reEsc(L("label.fixKind"))}:\\*\\*[ \\t]*(.*)$`, "m").exec(doc)?.[1]?.trim() ?? null;

  const facts = {
    root,
    item: state?.item ?? null,
    type: state?.type ?? null,
    origin,
    kind,
    stage: state?.stage ?? null,
    mode: state?.mode ?? null,
    flow: state?.flow ?? null,
    bail: state?.bail ?? null,
    // Fix branch-first-mainline AC-6 / R-2: the item ran on the mainline by
    // the user's waiver — only the branch reaches the page.
    mainlineWaived: typeof state?.mainlineWaived?.branch === "string" ? { branch: state.mainlineWaived.branch } : null,
    created: state?.created ?? null,
    doc: docPath,
    title: (doc.match(/^#\s+(?:[^:\n]+:\s*)?(.+)$/m) || [])[1]?.trim() ?? null,
    base: {
      ref: baseRef ?? null,
      commit: base,
      // The base the item recorded (a /hotfix): `item`, and `backTo` when it is not the configured
      // base — the branch that must receive it after the merge.
      ...(ownBase ? { item: ownBase, ...(ownBase !== configBase(cfg) ? { backTo: configBase(cfg) } : {}) } : {}),
    },
    diff: {
      files,
      totals: {
        files: files.length,
        added: files.reduce((n, f) => n + (f.added ?? 0), 0),
        removed: files.reduce((n, f) => n + (f.removed ?? 0), 0),
      },
      packages,
      testFiles,
      sourceFiles,
    },
    acs,
    rules,
    acEvidence,
    contestedRows,
    noTableAcs,
    specDrift,
    specs,
    gate,
    integrity,
    doubts,
    risk,
    readingGuide,
    visual,
    deltas,
    stamp,
    prose,
    outcome: bullets(outcomeText),
    e2e: e2eLine,
    deferred,
    publishedUrl,
    missing,
    // Feature pipeline-pl-1-33: the new pipeline's evidence.
    testLock,
    // Test-redundancy-reduce AC-29: new test files the doc justifies (information
    // only, never a condition of decide()).
    justifiedFiles: justifiedTestFiles(doc).filter((j) => testFiles.includes(j.file)),
    removedTests,
    unprovenRisks: proseBullets(docSection(doc, L("heading.unprovenRisks"))),
    models: state?.models ?? {},
    // Fix agent-effort-reduce AC-5: the effort each role ran at, recorded by
    // `wf.mjs model`; anything but an object (absent, null, a list) is {}.
    efforts: effortsOf(state?.efforts),
    cascade: state?.cascade !== null && typeof state?.cascade === "object" && !Array.isArray(state.cascade) ? state.cascade : null,
    // Feature agent-split-token-cut AC-13: the run-split plan of each role
    // (`wf.mjs lots`), {} without one.
    lots: lotsOf(state?.lots),
    // token-ledger AC-8: the doc's `## Token cost`, or { unavailable }; never in `missing`.
    tokens: tokensOf(doc),
    rewinds: state?.rewinds ?? [],
    // Hotfix sync-development-at-gate: every `wf.mjs sync` of the item.
    syncs: Array.isArray(state?.syncs) ? state.syncs : [],
    redCheck: state?.redCheck || state?.redCheckWaived ? { ...(state?.redCheck ?? {}), waived: state?.redCheckWaived ?? null } : null,
    escapesPl: {
      interfaceWaived: state?.interfaceWaived ?? null,
      laneForced: state?.laneForced ?? null,
      ...(state?.designSystemWaived ? { designSystemWaived: state.designSystemWaived } : {}),
      okfWaived: state?.okfWaived ?? null,
      // specs-ask-many-questions AC-21: only while the recorded interview does not open the lock itself.
      interviewWaived: effectiveWaiver(state, root),
    },
    // pipeline-writes-okf AC-19: the full OKF state `wf finish` checks
    // (every validator rule plus `okf-migrate --check --stamp`).
    okfBundle: okfStatus(root),
  };
  // retire-lane AC-20: a retire shows what left, what stayed and why, read from its evidence; its own
  // proof (retireProblems) is a reason of the decision. Other types have neither key.
  if (state?.type === "retire") {
    facts.retire = retireFacts(root, state, doc);
    facts.retireEmpty = Boolean(state.retireEmpty);
    // retire-r1-proof-by-clean AC-2: a failing check is a problem with a fixed text, never the error message.
    try {
      facts.retireProblems = retireProblems(root, state, retireDeps);
    } catch (e) {
      process.stderr.write(`retire.mjs check failed: ${e?.message ?? e}\n`);
      facts.retireProblems = ["retire.mjs check failed"];
    }
  }
  for (const title of requiredSections(facts)) missing.push(`## ${title} is empty in the doc`);
  facts.decision = decide(facts);
  return facts;
}

// Fix agent-effort-reduce AC-5: `state.efforts` when it is an object, else {}.
function effortsOf(efforts) {
  return efforts !== null && typeof efforts === "object" && !Array.isArray(efforts) ? efforts : {};
}

// Feature agent-split-token-cut AC-13: `state.lots` when it is an object
// (wf.mjs lots wrote it, validated), else {}.
function lotsOf(lots) {
  return lots !== null && typeof lots === "object" && !Array.isArray(lots) ? lots : {};
}

// feature token-diet AC-20: `gate.fold.folded` of the state as
// `[{ lens, runs, soloConfirmed }]` — `[]` without a fold or with no lens
// folded. An entry without a lens name is dropped.
function foldedLenses(fold) {
  const list = Array.isArray(fold?.folded) ? fold.folded : [];
  const count = (n) => (Number.isInteger(n) && n >= 0 ? n : null);
  return list
    .filter((f) => f && typeof f.lens === "string" && f.lens)
    .map((f) => ({ lens: f.lens, runs: count(f.runs), soloConfirmed: count(f.soloConfirmed) }));
}

// AC-12: `{ mode: "incremental", baseTree, remutated, carried }`,
// `{ mode: "full", reason }`, or null — no record, no result, neither field,
// both, or a malformed one (the rule of the FACTS segment, gate-mutate ›
// carryMode). Never throws.
function premutateCarry(record) {
  const c = carryMode(record && typeof record === "object" ? record.result : null);
  if (!c) return null;
  return c.mode === "full"
    ? { mode: "full", reason: c.reason }
    : { mode: "incremental", baseTree: c.baseTree, remutated: c.remutated, carried: c.carried };
}

// `{ noMutants, unreached }` (sorted path lists) from a premutate record:
// notMutated entries of reason `no-mutants`, and the paths gate-mutate's errors
// name as `unreached`. Null when both are empty or the record is malformed.
// Never throws.
function premutateReach(record) {
  const result = record && typeof record === "object" ? record.result : null;
  if (!result || typeof result !== "object") return null;
  const paths = (list) => [...new Set(list.filter((p) => typeof p === "string" && p))].sort();
  const notMutated = Array.isArray(result.notMutated) ? result.notMutated : [];
  const errors = Array.isArray(result.errors) ? result.errors : [];
  const noMutants = paths(notMutated.filter((n) => n?.reason === "no-mutants").map((n) => n.path));
  const unreached = paths(errors.flatMap((e) => (Array.isArray(e?.unreached) ? e.unreached : [])));
  return noMutants.length || unreached.length ? { noMutants, unreached } : null;
}

// A JSON object gate-mutate wrote beside a report, or null.
function sideFile(file) {
  try {
    const v = JSON.parse(readFileSync(file, "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

// The state `wf finish` archived, or null when the file is not one.
function archivedState(root, file) {
  if (!file) return null;
  try {
    const state = JSON.parse(readFileSync(isAbsolute(file) ? file : join(root, file), "utf8"));
    return state && typeof state === "object" && !Array.isArray(state) ? state : null;
  } catch {
    return null;
  }
}

// AC-39: the mandatory sections a flow 2 item left empty, by title. `wf finish`
// refuses on them and `missing` records them; an old item was never asked.
export function requiredSections(f) {
  if (f?.flow !== 2) return [];
  const empty = [];
  if (f.gate?.capReached && !(f.prose?.capWarnings ?? []).length) empty.push(CAP_SECTION);
  if (f.integrity?.weakening?.applies && !(f.prose?.weakenedTests ?? []).length) empty.push(WEAKENED_TESTS_SECTION);
  return empty;
}

// PL-17: what happened to the locked tests — edits the hook blocked or put
// back (test-lock.log, one JSON per line) and the files that were unlocked.
// Unlocks come from the append-only history unlock-record keeps
// (unlock-history.jsonl): the active set (unlocks.json) is emptied by
// `wf test-lock` and `stage docs`, long before the page is rendered.
// How each file was unlocked: `test-owner` (the test owner's edit, with the
// reason of its request); older entries carry `prompt`, `unlock` or no `via`.
function unlockFact(e) {
  return { file: e.file, at: e.at, via: e.via ?? "unlock", reason: e.reason ?? null };
}
export function testLockFacts(root) {
  const dir = join(root, ".claude", "state");
  const lines = (f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8").split("\n").filter((l) => l.trim()) : []);
  const blocked = lines("test-lock.log").length;
  const history = lines("unlock-history.jsonl").flatMap((l) => {
    try {
      const e = JSON.parse(l);
      return e?.file ? [unlockFact(e)] : [];
    } catch {
      return [];
    }
  });
  let active = [];
  const file = join(dir, "unlocks.json");
  if (existsSync(file)) {
    try {
      active = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      active = [];
    }
  }
  const unlocks = [];
  const current = Array.isArray(active) ? active.filter((u) => u?.file).map(unlockFact) : [];
  for (const u of [...history, ...current]) if (!unlocks.some((x) => x.file === u.file)) unlocks.push(u);
  // Test-redundancy-reduce AC-19: locked files that took an allowed append,
  // one entry per file, apart from the unlocks.
  const appends = [...new Set(readLockAppends(root).map((e) => e.file))];
  return { blocked, unlocks, appends };
}

// ------------------------------------------------------------ decide (AC-5/6)
// The page's verdict. Facts only: no field here is written by the agent as a
// judgement. Blocking reasons beat conditions; a green suite never offsets a
// risk, it just adds nothing.
export function decide(f) {
  const reasons = [];
  const conditions = [];
  // A run ended by `wf bail` never merges as it stands (AC-31).
  if (f.bail) {
    reasons.push(`run ended at ${f.bail.stage}: ${f.bail.reason}`);
    if (f.specDrift?.rows) reasons.push("the spec changed after approval");
  }
  const baseRef = f.base?.ref ?? "development";
  const verdict = f.gate?.verdict ?? null;
  const rows = f.gate?.rows ?? [];
  const open = (r) => new RegExp(L("rounds.openRe"), "i").test(r.result ?? "");
  const isBlocker = (r) => /^\s*\[blocker\]/i.test(r.finding ?? "");

  // Classified by the LEADING token: "PASS in round 3 (round 1 FAIL)" is a
  // pass that tells its history (F2).
  const lead = (verdict ?? "").trim();
  const isCap = /^ROUND CAP/i.test(lead);
  if (!verdict) {
    if (!f.retireEmpty) reasons.push("gate verdict missing from the doc (`Result:`)");
  } else if (/^FAIL\b/i.test(lead)) reasons.push(`gate failed: ${verdict}`);
  else if (!/^PASS\b/i.test(lead) && !isCap) {
    reasons.push(`gate verdict is neither PASS nor ROUND CAP REACHED: ${verdict}`);
  }
  // An AC marked GATE_PROOF_MARKER stands on the gate alone: a condition the
  // reader sees, and only when the gate passed having run the whole suite.
  // Docs write the scope as `all`, **all** or all alike.
  const gateRanAll = /^PASS\b/i.test(lead) && /^all\b/.test((f.gate?.scope ?? "").replace(/[`*\s]/g, ""));
  const gateProven = [];
  const retireTroubled = f.type === "retire" && (f.retireProblems ?? []).length > 0;
  for (const ac of f.acEvidence ?? []) {
    // retire-r1-proof-by-clean AC-1: a retire's R-n stands on the check, not on a test naming it.
    if (f.type === "retire" && /^R-\d+$/.test(ac.id)) {
      if (retireTroubled) reasons.push(`${ac.id} not proven: retire has a problem`);
      continue;
    }
    if (ac.verified) continue;
    if (ac.proof !== "gate") reasons.push(`${ac.id} has no test that names it`);
    else if (gateRanAll) gateProven.push(ac.id);
    else reasons.push(`${ac.id} marked **Proof:** gate without PASS with Scope all`);
  }
  for (const r of rows.filter((r) => open(r) && isBlocker(r))) {
    reasons.push(`open blocker (round ${r.round}): ${r.finding}`);
  }
  const focus = f.integrity?.focusSkips ?? [];
  for (const s of focus.filter((s) => s.kind === "only")) {
    reasons.push(`\`.only\` added in ${s.file}:${s.line} — the suite runs only that test`);
  }
  // retire-lane AC-20: a retire that touched code, left its plan or did not prove what it took out
  // never merges as it stands.
  const retireTrouble = f.retireProblems ?? [];
  if (retireTrouble.length) reasons.push(`retire has a problem: ${retireTrouble[0]}${retireTrouble.length > 1 ? ` (+${retireTrouble.length - 1})` : ""}`);
  // pipeline-writes-okf AC-19: a bundle `finish` would refuse never merges as
  // it stands — unless the finish skipped the check on the record (below).
  // Without a bundle nothing is said.
  const okf = f.okfBundle;
  const okfWaived = f.escapesPl?.okfWaived ?? null;
  const hasBundle = Boolean(okf) && !okf.skipped;
  if (hasBundle && !okfWaived && !okf.ok) {
    const problems = okf.problems ?? [];
    reasons.push(`invalid OKF bundle: ${problems.length} problem(s) — ${problems[0] ?? "?"}`);
  }

  if (isCap) conditions.push("round cap reached (ROUND CAP REACHED)");
  // Fix branch-first-mainline AC-6: no item branch, so no merge approval
  // stood between the commits and the mainline.
  if (f.mainlineWaived?.branch) conditions.push(`work directly on ${f.mainlineWaived.branch}: waived by the user`);
  for (const id of gateProven) conditions.push(`${id} proven by the gate, without its own test`);
  const deferredRows = rows.filter((r) => open(r) && !isBlocker(r));
  if (deferredRows.length) {
    conditions.push(`${deferredRows.length} gate finding(s) deferred or open`);
  }
  for (const m of f.risk?.migrations ?? []) {
    conditions.push(`migration \`${m.path}\` must be applied before the server deploy`);
    if (m.irreversible) conditions.push(`migration \`${m.path}\` is irreversible: ${m.statements.join("; ")}`);
  }
  if (f.type === "feature" && (!f.e2e || new RegExp(`^\\s*${L("e2e.noRe")}(?![\\p{L}\\p{N}_])`, "iu").test(f.e2e))) {
    conditions.push(`no e2e coverage: ${f.e2e ?? "line \`E2E coverage\` missing"}`);
  }
  for (const [pkg, m] of Object.entries(f.integrity?.mutation ?? {})) {
    const loose = (m.survivors ?? []).filter((s) => !s.justified && !s.arid);
    // AC-42: outside a risk axis a survivor is a warning, counted apart.
    const warned = loose.filter((s) => s.risk === false).length;
    if (loose.length > warned) {
      conditions.push(`${loose.length - warned} surviving mutant(s) without justification in ${pkg}`);
    }
    // AC-58: with a draw, the count is of the SAMPLE — say what total it stands for.
    const d = m.sampling;
    if (d && warned) {
      const one = (n) => Number(n).toFixed(1);
      const estimate = Math.round((warned * d.population) / d.sampled);
      conditions.push(
        `${warned} live mutant(s) in the sample outside a risk path — estimate of ~${estimate} in total ` +
          `(sample of ${d.sampled} of ${d.population} lines, score ${one(d.score)}% ±${one(d.margin)}) in ${pkg}`
      );
    } else if (warned) conditions.push(`${warned} live mutant(s) outside a risk path (warning) in ${pkg}`);
  }
  for (const r of f.contestedRows ?? []) conditions.push(`contested example row: ${r.row} — ${r.reason}`);
  const noTable = (f.noTableAcs ?? []).length;
  if (noTable) conditions.push(`${noTable} AC(s) without an example table`);
  if (f.specDrift?.interface) conditions.push("Interface changed after the spec approval");
  if (f.escapesPl?.interviewWaived) conditions.push(`interview skipped: ${f.escapesPl.interviewWaived}`);
  if (f.integrity?.escapes?.specPageWaived) {
    conditions.push(`spec page skipped: ${f.integrity.escapes.specPageWaived}`);
  }
  for (const s of focus.filter((s) => s.kind !== "only")) {
    conditions.push(`test disabled (${s.kind}) in ${s.file}:${s.line}`);
  }
  if (f.visual?.frontendTouched && !(f.prose?.visual?.images ?? []).length) {
    conditions.push("frontend touched without visual proof");
  }
  // Feature pipeline-pl-1-33: tests the test owner unlocked, risks nobody
  // could reproduce, ACs the red check could not run, and escapes taken.
  for (const u of f.testLock?.unlocks ?? []) conditions.push(`test changed by the test owner: ${u.file}`);
  // Fix a1-a2-follow-ups (AC-4): a test the approved spec removed is a
  // condition, never a silent absence.
  for (const r of f.removedTests ?? []) conditions.push(`test removed by the spec: ${r.path} — ${r.reason}`);
  // A stage that went back skipped nothing on paper but re-ran on new ground.
  for (const r of f.rewinds ?? []) conditions.push(`stage went back from ${r.from} to ${r.to}: ${r.reason}`);
  // Hotfix sync-development-at-gate: a locked test both sides changed kept
  // the item's version — development's change waits for the test owner.
  for (const s of f.syncs ?? [])
    for (const file of s.kept ?? [])
      conditions.push(`development sync: a locked test changed on both sides kept the item's version, pending the test owner: ${file}`);
  for (const r of f.unprovenRisks ?? []) conditions.push(`unproven risk: ${r}`);
  // defect-origin-trace AC-7: a weak origin is a condition, never a reason.
  conditions.push(...originConditions(f));
  // gate-convergence-v2 AC-11/13: a round re-run, survivors let through a
  // round's door, and a skipped preflight judge are the reader's to weigh.
  for (const r of f.gate?.retries ?? []) conditions.push(`round ${r.round} re-run after an infrastructure failure: ${r.reason}`);
  for (const w of f.gate?.premutateWaivers ?? []) {
    conditions.push(`surviving mutants accepted at the opening of round ${w.round + 1}: ${w.reason}`);
  }
  if (f.gate?.preflightWaived) conditions.push(`preflight skipped: ${f.gate.preflightWaived}`);
  const rc = f.redCheck ?? {};
  if ((rc.e2eOnly ?? []).length) conditions.push(`AC without RED check (e2e only): ${rc.e2eOnly.join(", ")}`);
  if ((rc.dbOnly ?? []).length) conditions.push(`AC without RED check (database only): ${rc.dbOnly.join(", ")}`);
  if (rc.waived) conditions.push(`RED check skipped: ${rc.waived}`);
  if (f.escapesPl?.interfaceWaived) conditions.push(`Interface check skipped: ${f.escapesPl.interfaceWaived}`);
  if (f.escapesPl?.designSystemWaived) conditions.push(`UI changed without the design system: ${f.escapesPl.designSystemWaived}`);
  if (f.escapesPl?.laneForced) conditions.push(`/hotfix lane forced over a risk path: ${f.escapesPl.laneForced}`);
  if (hasBundle && okfWaived) conditions.push(`OKF check skipped at finish: ${okfWaived}`);
  const notTested = f.prose?.notTested ?? [];
  if (notTested.length) conditions.push(`not tested: ${notTested.join("; ")}`);
  // retire-lane AC-20: the page of a retire is built from the plan and the evidence; an empty prose
  // section of a retire stays in `missing` but is not a condition of the verdict.
  const gaps = (f.missing ?? []).filter((m) => f.type !== "retire" || !/ is empty in the doc$/.test(m));
  if (gaps.length) conditions.push(`${gaps.length} gap(s) in the page facts`);

  let out;
  if (reasons.length) {
    out = { verdict: "DO NOT MERGE", action: `do not merge; resolve first: ${reasons[0]}` };
  } else if (conditions.length) {
    const mig = (f.risk?.migrations ?? [])[0];
    const action = mig
      ? `apply \`${mig.path}\` before the server deploy; then merge into \`${baseRef}\``
      : isCap
        ? deferredRows.length
          ? `decide the ${deferredRows.length} deferred findings of the cap before merging`
          : "decide what was left open at the cap before merging"
        : `check before merging: ${conditions[0]}`;
    out = { verdict: "MERGE WITH CONDITIONS", action };
  } else {
    out = { verdict: "MERGE", action: `merge into \`${baseRef}\`` };
  }
  return { ...out, reasons, conditions };
}

// ---------------------------------------------------------------------- CLI
import { runAsMain } from './run-as-main.mjs';
const mainArgv1 = process.argv[1];
const mainUrl = import.meta.url;
if (runAsMain(mainArgv1, mainUrl)) {
  const argv = process.argv.slice(2);
  const flag = (name) => {
    const i = argv.indexOf(name);
    return i === -1 ? null : argv[i + 1] ?? null;
  };
  const facts = collectFacts({ docFlag: flag("--doc"), baseFlag: flag("--base"), stateFlag: flag("--state") });
  process.stdout.write(JSON.stringify(facts, null, 2) + "\n");
}
