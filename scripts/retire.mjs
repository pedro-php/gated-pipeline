#!/usr/bin/env node
// retire — the retire lane (`/retire <path|glob>`, feature retire-lane): the one lane that removes
// existing tests, with proof (kills + line coverage + a judge's refutation), never touching code and
// only inside what the user approved.
//
//   node .claude/hooks/retire.mjs collect              nominations of the target
//   node .claude/hooks/retire.mjs subjects             the subjects of the target, read only
//   node .claude/hooks/retire.mjs plan <subject> <file> the picker's lines of one subject, judged, into the doc
//   node .claude/hooks/retire.mjs prove <subject>      coverage (or Stryker on risk paths) of one subject
//   node .claude/hooks/retire.mjs witness <P-n> <patch> | restore <P-n|G-n> --reason <reason>
//   node .claude/hooks/retire.mjs check                retireProblems of the item (exit 1 on any problem)
//
// Exit 0 ok · 1 refusal or problem · 2 usage, another run or a measurement that failed.
// Everything this file prints or writes holds test keys, ids, paths, numbers and closed reasons only —
// the one exception is `<report>.stryker.log`, the tail of a failed Stryker run, kept under `reports/`
// (outside git) and never printed. Tests that read source as text stay out of the Stryker test set.

import { cli as gcli, cliShort as gcliShort, engineEnv, SCRIPTS } from "./plugin-root.mjs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { BACKUP, importSpecifiers, liveRuns, markRun, maskCode, readsSourceAsText, regexCanStart, resolveRelative, restoreDeadRuns, unmarkRun } from "./gate-mutate.mjs";
import { commandProgram, hookRegistry } from "./packages.mjs";
import { loadConfig } from "./config.mjs";
import { waiverClause } from "./interview.mjs";
import { pidAlive, pidStartOf, withHeavySlot, withLockSync } from "./heavy-slot.mjs";
import { classifyPath, findRoot, hasPublished, readState, stateDir } from "./state.mjs";
import { rowsFingerprint, sectionLines } from "./spec-rows.mjs";
import { exitAfterFlush } from "./exit-after-flush.mjs";
import { strykerChildEnv } from "./stryker-gate-options.mjs";
import { riskReader, subjectOf, testIds, testsWithChain } from "./test-dedupe.mjs";
import { nameMatches, testNames } from "./unique-kills.mjs";
import { testTitlePaths } from "./test-weight.mjs";
import { L, reEsc } from "./locale.mjs";

const SEP = " › ";
const BUDGET_MINUTES = 1800;
const DEDUPE_DIR = "reports/mutation/dedupe";
const byBytes = (a, b) => Buffer.compare(Buffer.from(String(a)), Buffer.from(String(b)));
const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const toPosix = (p) => p.split(sep).join("/");
const round2 = (x) => Math.round(x * 100) / 100;
const sha256 = (s) => createHash("sha256").update(s).digest("hex");

let registryCache = null;
const registry = () => (registryCache ??= hookRegistry());

// ------------------------------------------------------------------ owners (feature retire-any-path)
//
// The retire lane works on any repo-relative path. A file's owner is the deepest configured package
// (gated.config.json `packages`, discovered `packages/<x>`) whose dir holds it, else the repo root.
// The owner gives the runner (jest, jest-esm, vitest, or node's own `node --test`), the dir the runner
// starts in and the source dirs (`sourceDirs`; the root owner: the whole tree but test and vendor dirs).

const RUNNERS = new Set(["jest", "jest-esm", "vitest", "node"]);
// Directory names a target never reaches into and a walk never enters.
const VENDOR_DIRS = new Set(["node_modules", ".git", ".stryker-tmp"]);
// Directory names whose files are test support, never source.
const SUPPORT_DIRS = new Set(["test", "tests", "__tests__", "__mocks__", "__fixtures__", "fixtures", "node_modules", ".stryker-tmp"]);
const DEFAULT_TEST_FILE = /\.(?:spec|test)\.[cm]?[jt]sx?$/;
const NODE_TEST_IMPORT = /(?:\bfrom\s*|\brequire\s*\(\s*|\bimport\s*\(\s*|\bimport\s+)["']node:test["']/;

const inDir = (dir, file) => dir === "." || file === dir || file.startsWith(`${dir}/`);
const underDir = (dir, rel) => (dir === "." ? rel : `${dir}/${rel}`);
const relToDir = (dir, file) => (dir === "." ? file : file.slice(dir.length + 1));

// The engine's own dir, repo-relative, when it sits inside the repo (a vendored copy); else null.
function engineDirIn(root) {
  const rel = toPosix(relative(resolve(root), SCRIPTS));
  return rel && rel !== ".." && !rel.startsWith("../") && !rel.startsWith("/") ? rel : null;
}

// The runner of the repo root, read off its package.json: vitest, jest, else node's own.
function rootRunner(root) {
  let json = null;
  try {
    json = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  } catch {
    json = null;
  }
  const deps = { ...(isObj(json?.dependencies) ? json.dependencies : {}), ...(isObj(json?.devDependencies) ? json.devDependencies : {}) };
  if (Object.hasOwn(deps, "vitest")) return "vitest";
  if (Object.hasOwn(deps, "jest")) return json?.type === "module" ? "jest-esm" : "jest";
  return "node";
}

// Every owner, deepest dir first, the root owner last.
function owners(root) {
  const configured = registry()
    .filter((e) => typeof e.dir === "string" && e.dir !== "" && e.dir !== "." && !e.dir.startsWith("/") && !e.dir.split("/").includes(".."))
    .sort((a, b) => b.dir.split("/").length - a.dir.split("/").length || byBytes(a.dir, b.dir));
  return [...configured, { id: ".", dir: ".", kind: "root", runner: rootRunner(root), testFile: DEFAULT_TEST_FILE, sourceDirs: ["."] }];
}
const ownerOf = (root, file) => owners(root).find((o) => inDir(o.dir, file));
const testFileRe = (owner) => (owner.testFile instanceof RegExp ? owner.testFile : DEFAULT_TEST_FILE);

// Whether a test file is written for node's own runner (it imports `node:test`).
function usesNodeTest(root, file) {
  try {
    return NODE_TEST_IMPORT.test(readFileSync(join(root, file), "utf8"));
  } catch {
    return false;
  }
}

// The owner that runs `tests` (repo-relative, one owner): its runner is node's own when every test
// imports `node:test`, whatever the owner's configured runner is. A root with no jest or vitest has no
// runner for any other test (a Playwright spec, say): runner null, never a guess.
function entryFor(root, tests) {
  const owner = tests.length ? ownerOf(root, tests[0]) : null;
  if (!owner) return null;
  if (tests.every((t) => usesNodeTest(root, t))) return { ...owner, runner: "node" };
  return owner.runner === "node" ? { ...owner, runner: null } : owner;
}

// Whether a repo-relative file is source of its owner: code in one of its source dirs, no test, no
// declaration, nothing under a test-support or vendor dir.
function isSource(root, file) {
  if (!MUTABLE.test(file) || file.endsWith(".d.ts") || TEST_NAME.test(file)) return false;
  const owner = ownerOf(root, file);
  if (!owner) return false;
  const rel = relToDir(owner.dir, file);
  if (rel.split("/").slice(0, -1).some((d) => SUPPORT_DIRS.has(d))) return false;
  const dirs = Array.isArray(owner.sourceDirs) && owner.sourceDirs.length ? owner.sourceDirs : ["src"];
  return dirs.some((d) => d === "." || rel.startsWith(`${d}/`));
}

// The owners whose dirs hold the item's Stryker spend (every one, for a tally of the item).
const ownerDirs = (root) => owners(root).map((o) => o.dir);

// Why the lane never measures a test file, or null: what the path alone says (a db-spec, an e2e-spec,
// a vendor dir), then — given `root` — what its owner says (a runner the lane does not drive), then
// what its text says (reads source as text, a specRows runner).
const DB_SPEC = /\.db-spec\.[cm]?[jt]sx?$/;
const E2E_SPEC = /\.e2e-spec\.[cm]?[jt]sx?$/;
export function retireProtection(facts = {}, root = null) {
  const file = facts?.file;
  if (typeof file !== "string" || !file) throw new Error("empty test file");
  if (file.split("/").some((seg) => VENDOR_DIRS.has(seg))) return "vendor dir";
  if (E2E_SPEC.test(file)) return "e2e-spec outside the runner";
  if (DB_SPEC.test(file)) return "db-spec outside Stryker";
  if (root !== null) {
    const engine = engineDirIn(root);
    if (engine && inDir(engine, file)) return "engine file";
    const runner = entryFor(root, [file])?.runner;
    if (!runner) return "no runner";
    if (!RUNNERS.has(runner)) return `runner ${runner} not supported`;
  }
  if (facts.readsSourceAsText) return "reads source as text";
  if (facts.callsSpecRows) return "specRows runner";
  return null;
}

// ------------------------------------------------------------------ sections of a doc

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The body of every `## <heading>` section of the doc, in order.
function sectionsOf(doc, heading) {
  const lines = String(doc ?? "").split("\n");
  const out = [];
  const head = new RegExp(`^##\\s+${escapeRe(heading)}\\s*$`);
  for (let i = 0; i < lines.length; i++) {
    if (!head.test(lines[i])) continue;
    const body = [];
    for (i += 1; i < lines.length && !/^##\s/.test(lines[i]); i++) body.push(lines[i]);
    i -= 1;
    out.push(body.join("\n"));
  }
  return out;
}

// ------------------------------------------------------------------ AC-3 nominations

const NOMINATION_HEADING = L("heading.retireCandidates");
// The doc breaks lines on LF and CR only, so the readers of its one-line formats (this one, the
// `P-n` line of the plan) take any other character as text — `[^\n\r]`, never `.`, which in
// JavaScript also stops at U+2028 and U+2029 (an encodeCodeSpan output and a proof may hold them);
// and never the `m` flag, whose `^`/`$` treat them as line ends too.
const NOMINATION_REST = /^ — (\S[^\n\r]*)$/;
const PLACEHOLDER_LINE = new RegExp(`^- _\\(${reEsc(L("placeholder.none"))}\\)_$`);

// An HTML comment is not a nomination (the templates carry an example line inside one): it is
// blanked, keeping its line breaks. A `<!--` quoted in a code span opens nothing — the reading of
// spec-rows.mjs.
const withoutComments = (text) =>
  String(text ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/`[^`\n]*`|<!--[\s\S]*?-->/g, (m) => (m.startsWith("`") ? m : m.replace(/[^\n]/g, "")));

// The doc as its reader sees it: comments blanked (withoutComments) and every line of a fenced code
// block, its markers too, blanked — line breaks kept. A fence opens and closes as markdown reads it
// (the same character, at least as long, nothing after the closing marker; a backtick marker whose
// info string holds a backtick opens nothing); one never closed runs to the end of the doc.
const FENCE_OPEN = /^[ \t]*(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^[ \t]*(`{3,}|~{3,})[ \t]*$/;
function visibleText(text) {
  let fence = null;
  const out = [];
  for (const line of withoutComments(text).split("\n")) {
    if (fence) {
      const c = FENCE_CLOSE.exec(line);
      if (c && c[1][0] === fence[0] && c[1].length >= fence.length) fence = null;
      out.push("");
      continue;
    }
    const f = FENCE_OPEN.exec(line);
    if (f && !(f[1][0] === "`" && f[2].includes("`"))) {
      fence = f[1];
      out.push("");
    } else out.push(line);
  }
  return out.join("\n");
}

// A text as a one-line CommonMark code span with a variable fence: `\`, LF and CR are escaped
// (`\\`, `\n`, `\r`) in one pass, the fence is one backtick longer than the longest run inside,
// and one space goes on each side when the escaped text starts or ends with a backtick, or starts
// and ends with a space without being all spaces.
export function encodeCodeSpan(text) {
  const escaped = String(text).replace(/[\\\n\r]/g, (c) => (c === "\\" ? "\\\\" : c === "\n" ? "\\n" : "\\r"));
  const longest = Math.max(0, ...(escaped.match(/`+/g) ?? []).map((r) => r.length));
  const fence = "`".repeat(longest + 1);
  const pad = /^`|`$/.test(escaped) || (escaped.startsWith(" ") && escaped.endsWith(" ") && /[^ ]/.test(escaped));
  return pad ? `${fence} ${escaped} ${fence}` : `${fence}${escaped}${fence}`;
}

// Reads the code span that opens at `from` in `line`: `{ text, end }` (end = index after the
// closing fence), or null when `line[from]` is no backtick or the fence never closes. The closing
// run has exactly the opening run's length; one space is stripped from each side when both sides
// have one and the content is not all spaces; the escapes are undone in one pass (an unknown `\x`
// and a trailing `\` stay literal).
function readCodeSpan(line, from) {
  if (line[from] !== "`") return null;
  let open = from;
  while (line[open] === "`") open += 1;
  const n = open - from;
  let i = open;
  while (i < line.length) {
    if (line[i] !== "`") {
      i += 1;
      continue;
    }
    let j = i;
    while (line[j] === "`") j += 1;
    if (j - i === n) {
      let raw = line.slice(open, i);
      if (raw.length > 1 && raw.startsWith(" ") && raw.endsWith(" ") && /[^ ]/.test(raw)) raw = raw.slice(1, -1);
      const text = raw.replace(/\\([\\nr])/g, (_, c) => (c === "\\" ? "\\" : c === "n" ? "\n" : "\r"));
      return { text, end: j };
    }
    i = j;
  }
  return null;
}

// The inverse of encodeCodeSpan; a string that is not exactly one code span gives null.
export function decodeCodeSpan(span) {
  const s = String(span);
  const r = readCodeSpan(s, 0);
  return r && r.end === s.length ? r.text : null;
}

// `` `file` › `title` `` at the start of `s`: `{ file, title, rest }` or null (a fence that does
// not close, a missing separator).
function readFileTitle(s) {
  const f = readCodeSpan(s, 0);
  if (!f || !s.startsWith(" › ", f.end)) return null;
  const t = readCodeSpan(s, f.end + 3);
  return t ? { file: f.text, title: t.text, rest: s.slice(t.end) } : null;
}

// One nomination line (trimmed): `{ file, title, reason }`, or null when it is outside the format.
function readNomination(line) {
  if (!line.startsWith("- ")) return null;
  const ft = readFileTitle(line.slice(2));
  const r = ft && ft.rest.match(NOMINATION_REST);
  return r ? { file: ft.file, title: ft.title, reason: r[1].trim() } : null;
}

// `text` is a doc: only its first `## Retirement candidates` is read, and a doc without that
// section nominates nothing. A repeated section is a problem; the first one is still read. Every
// line of it but a blank one and the placeholder is a nomination or `line out of format` — a
// `*`, `+` or `1.` bullet and prose are never skipped in silence (AC-21).
export function parseNominations(text) {
  const sections = sectionsOf(withoutComments(text), NOMINATION_HEADING);
  const entries = [];
  const problems = [];
  if (sections.length > 1) problems.push("repeated section");
  for (const raw of (sections[0] ?? "").split("\n")) {
    const line = raw.trim();
    if (!line || PLACEHOLDER_LINE.test(line)) continue;
    const m = readNomination(line);
    if (!m) problems.push("line out of format");
    else entries.push(m);
  }
  return { entries, problems };
}

// AC-22: the doc with the gate's redundant tests added to `## Retirement candidates`, file and
// title written with encodeCodeSpan (nothing is left out: `skipped` is always empty). The present
// lines stay as they are; the new ones follow, in byte order of their key, for a test with no line
// yet (file and title compared decoded); the placeholder goes away when a line is added; a missing
// section is created.
export function mergeNominations(doc, tests) {
  const skipped = [];
  const wanted = new Map();
  for (const t of tests) {
    wanted.set(`${t.file}${SEP}${t.name}`, `- ${encodeCodeSpan(t.file)} › ${encodeCodeSpan(t.name)} — redundant in the gate`);
  }
  const text = String(doc ?? "");
  const lines = text.split("\n");
  const at = lines.findIndex((l) => new RegExp(`^##\\s+${escapeRe(NOMINATION_HEADING)}\\s*$`).test(l));
  let end = lines.length;
  if (at >= 0) {
    const next = lines.findIndex((l, i) => i > at && /^##\s/.test(l));
    if (next >= 0) end = next;
  }
  const kept = at >= 0 ? lines.slice(at + 1, end).filter((l) => l.trim() && !PLACEHOLDER_LINE.test(l.trim())) : [];
  const present = new Set(
    kept.map((k) => readNomination(k.trim())).filter(Boolean).map((e) => `${e.file}${SEP}${e.title}`),
  );
  const fresh = [...wanted].filter(([key, line]) => !present.has(key) && !kept.some((k) => k.trim() === line)).sort(([p], [q]) => byBytes(p, q)).map(([, line]) => line);
  if (!fresh.length) return { doc: text, skipped };
  const body = [...kept, ...fresh];
  if (at < 0) return { doc: `${text.replace(/\n*$/, "\n")}\n## ${NOMINATION_HEADING}\n\n${body.join("\n")}\n`, skipped };
  const tail = end < lines.length ? ["", ...lines.slice(end)] : [""];
  return { doc: [...lines.slice(0, at + 1), "", ...body, ...tail].join("\n"), skipped };
}

// What `finish` reads: the format only, never whether a test exists. A doc without the section, a
// repeated section, a line outside the format and the template's own example line are problems.
export function nominationProblems(doc) {
  const source = withoutComments(doc);
  // The section is found as parseNominations finds it (sectionsOf: lines split on LF only).
  if (!sectionsOf(source, NOMINATION_HEADING).length) return [`section missing: ## ${NOMINATION_HEADING}`];
  const { entries, problems } = parseNominations(source);
  if (entries.some((e) => [e.file, e.title, e.reason].some((v) => /^<[^>]*>$/.test(v)))) problems.push("template placeholder (`<file>` › `<title>` — <reason>) is not a nomination");
  return problems;
}

// Whether a repo-relative file lies in the target (an exact path, a directory or a glob). A `**`
// that is a whole segment followed by `/` matches zero or more directories (`dir/**/*.spec.ts`
// holds the specs directly in `dir`); any other `**` matches anything.
function targetMatcher(target) {
  if (!/[*?]/.test(target)) return (file) => file === target || file.startsWith(`${target}/`);
  let re = "";
  for (let i = 0; i < target.length; i++) {
    const c = target[i];
    if (c === "*" && target[i + 1] === "*") {
      const segment = (i === 0 || target[i - 1] === "/") && target[i + 2] === "/";
      re += segment ? "(?:.*/)?" : ".*";
      i += segment ? 2 : 1;
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += escapeRe(c);
  }
  const rx = new RegExp(`^${re}$`);
  return (file) => rx.test(file);
}

// How many tests of the file carry the full name `title`, and whether one of them may (a `.each`
// or template title).
function titleStatus(source, file, title) {
  const read = testTitlePaths(source, file);
  let count = 0;
  if (read) {
    for (const path of read.paths) {
      const plain = path.every((l) => l.kind === "text" && !l.each && l.parts.length === 1);
      if (plain && path.map((l) => l.parts[0]).join(" ") === title) count += 1;
    }
  }
  if (count > 1) return "repeated";
  if (count === 1) return "found";
  return nameMatches(title, testNames(source, file)) ? "found" : "missing";
}

// R-1: reads `title` the way `plan` needs it. A full name of one literal test (or one the old reader
// finds) stands as written; a full name of two or more is `repeated`; otherwise a title equal to the
// last k titles of the chain of exactly one literal test is completed to that test's full name
// (`ambiguous` for two or more, `missing` for none). A literal test has only one-part text levels.
export function completeTitle(source, file, title) {
  const read = testTitlePaths(source, file);
  if (!read) return { status: nameMatches(title, testNames(source, file)) ? "found" : "missing", title };
  const chains = [];
  for (const path of read.paths) {
    const plain = path.every((l) => l.kind === "text" && !l.each && l.parts.length === 1);
    if (plain) chains.push(path.map((l) => l.parts[0]));
  }
  const exact = chains.filter((c) => c.join(" ") === title).length;
  if (exact > 1) return { status: "repeated", title };
  if (exact === 1) return { status: "found", title };
  if (nameMatches(title, testNames(source, file))) return { status: "found", title };
  const near = chains.filter((c) => {
    for (let k = 1; k < c.length; k++) if (c.slice(-k).join(" ") === title) return true;
    return false;
  });
  if (near.length === 1) return { status: "completed", title: near[0].join(" ") };
  return { status: near.length >= 2 ? "ambiguous" : "missing", title };
}

const NOMINATION_DIRS = ["docs/features", "docs/fixes"];

export function collectNominations(root, target, _deps = {}) {
  const inTarget = targetMatcher(target);
  const found = new Map();
  const skipped = new Map();
  const skip = (key, reason) => skipped.set(`${key}\0${reason}`, { key, reason });
  for (const dir of NOMINATION_DIRS) {
    const abs = join(root, dir);
    if (!existsSync(abs)) continue;
    const docs = readdirSync(abs).filter((n) => n.endsWith(".md")).sort(byBytes);
    for (const name of docs) {
      const doc = `${dir}/${name}`;
      const { entries, problems } = parseNominations(readFileSync(join(abs, name), "utf8"));
      for (const p of problems) skip(doc, p);
      for (const e of entries) {
        if (!inTarget(e.file)) continue;
        const key = `${e.file}${SEP}${e.title}`;
        if (e.file.split("/").includes("..") || e.file.startsWith("/") || e.file.includes("\\")) {
          skip(key, "invalid path");
          continue;
        }
        let protectedBy = null;
        try {
          protectedBy = retireProtection({ file: e.file }, root);
        } catch (err) {
          protectedBy = err.message;
        }
        if (protectedBy) {
          skip(key, `protected: ${protectedBy}`);
          continue;
        }
        const fileAbs = join(root, e.file);
        if (!existsSync(fileAbs)) {
          skip(key, "no longer exists");
          continue;
        }
        const status = titleStatus(readFileSync(fileAbs, "utf8"), e.file, e.title);
        if (status === "missing") skip(key, "title not found");
        else if (status === "repeated") skip(key, "title repeated in the file");
        else {
          const hit = found.get(key) ?? { file: e.file, title: e.title, origins: [] };
          if (!hit.origins.includes(doc)) hit.origins.push(doc);
          found.set(key, hit);
        }
      }
    }
  }
  const candidates = [...found.values()].map((c) => ({ ...c, origins: [...c.origins].sort(byBytes) })).sort((a, b) => byBytes(`${a.file}${SEP}${a.title}`, `${b.file}${SEP}${b.title}`));
  return { candidates, skipped: [...skipped.values()] };
}

// ------------------------------------------------------------------ target

// The part of a target before its first glob segment: the dir a walk of it starts from ("." for all).
function staticBase(target) {
  const parts = target.split("/");
  const at = parts.findIndex((p) => /[*?]/.test(p));
  const base = at === -1 ? parts : parts.slice(0, at);
  return base.length ? base.join("/") : ".";
}

// Any repo-relative path, directory or glob (feature retire-any-path), but none that reaches into a
// vendor dir (`node_modules`, `.git`, `.stryker-tmp`) or into the engine's own copy in the repo.
export function canonicalTarget(raw, root = null) {
  if (typeof raw !== "string" || raw.trim() === "") return { error: "target missing" };
  let t = raw.trim();
  if (t.startsWith("/")) return { error: "invalid target: absolute path" };
  if (t.includes("\\") || t.includes("\0")) return { error: "invalid target: characters" };
  t = t.replace(/\/{2,}/g, "/");
  while (t.startsWith("./")) t = t.slice(2);
  t = t.replace(/\/+$/, "");
  if (t.split("/").includes("..")) return { error: "invalid target: .." };
  if (t === "" || t === ".") t = "**";
  const vendor = t.split("/").find((seg) => VENDOR_DIRS.has(seg));
  if (vendor) return { error: `invalid target: ${vendor}` };
  const engine = root ? engineDirIn(root) : null;
  if (engine && inDir(engine, staticBase(t))) return { error: "invalid target: the engine" };
  return { target: t };
}

// The runnable test files of the target: what `wf.mjs start <slug> retire <target>` needs to find
// before it opens an item. A test file is one its owner's test pattern (`testFile`; the root owner:
// `*.spec.*`, `*.test.*`) names, never a db-spec or an e2e-spec, run by a runner the lane drives.
// Vendor dirs and the engine's own copy are never walked. Repo-relative, byte order.
export function targetTestFiles(root, target) {
  const inTarget = targetMatcher(target);
  const engine = engineDirIn(root);
  const files = [];
  const walk = (rel) => {
    let dirents = [];
    try {
      dirents = readdirSync(join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of dirents) {
      const child = rel === "." ? d.name : `${rel}/${d.name}`;
      if (d.isDirectory()) {
        if (!VENDOR_DIRS.has(d.name) && child !== engine) walk(child);
      } else if (d.isFile() && TEST_NAME.test(d.name) && !/\.(?:db|e2e)-spec\./.test(d.name) && inTarget(child)) {
        const owner = ownerOf(root, child);
        if (owner && testFileRe(owner).test(relToDir(owner.dir, child)) && RUNNERS.has(entryFor(root, [child])?.runner)) files.push(child);
      }
    }
  };
  const base = staticBase(target);
  let start = base;
  // An exact file: its dir is walked.
  try {
    if (base !== "." && !lstatSync(join(root, base)).isDirectory()) start = base.includes("/") ? base.slice(0, base.lastIndexOf("/")) : ".";
  } catch {
    return [];
  }
  if (start.split("/").some((seg) => VENDOR_DIRS.has(seg)) || (engine && inDir(engine, start))) return [];
  walk(start);
  return files.sort(byBytes);
}

// ------------------------------------------------------------------ subjects (what the picker reads)

const SOURCE_EXT = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"];
const TEST_SUFFIX = /\.(?:spec|test)\.[cm]?[jt]sx?$/;
const MUTABLE = /\.[cm]?[jt]sx?$/;
const TEST_NAME = /\.(?:spec|test|db-spec|e2e-spec)\.[cm]?[jt]sx?$/;

// The source a test file names (`x.spec.ts` → `x.ts`, repo-relative), or null when none exists.
function siblingSource(root, testRel) {
  const base = testRel.replace(TEST_SUFFIX, "");
  const ext = SOURCE_EXT.find((e) => existsSync(join(root, `${base}${e}`)));
  return ext ? `${base}${ext}` : null;
}

// What a test file imports directly (the forms the gate reads): `files` are the repo-relative files of
// its owner it resolves to, in any folder (a source dir, a `test/` support file, …); `unresolved` is true
// when an import cannot be resolved statically. Each reader keeps what it needs: `srcFiles` for the
// subject's source and the risk (AC-1, AC-2), every file for what a proof stands on (AC-17, AC-20).
function directImports(root, testRel) {
  const owner = ownerOf(root, testRel);
  const pkgRel = relToDir(owner.dir, testRel);
  const pkgDir = join(root, owner.dir);
  let text = "";
  try {
    text = readFileSync(join(root, testRel), "utf8");
  } catch {
    return { files: [], unresolved: true };
  }
  const files = new Set();
  let unresolved = /\b(?:import|require)\s*\(\s*(?!['"])(?!`[^`$]*`\s*[,)])[^\s)]/.test(text);
  for (const spec of importSpecifiers(text)) {
    const relative = spec === "." || spec === ".." || spec.startsWith("./") || spec.startsWith("../");
    if (!relative && !spec.startsWith("src/")) continue;
    const hit = relative ? resolveRelative(pkgDir, pkgRel, spec) : resolveRelative(pkgDir, "_", `./${spec}`);
    if (hit === null) unresolved = true;
    else files.add(underDir(owner.dir, hit));
  }
  return { files: [...files].sort(byBytes), unresolved };
}

// The repo-relative files of a list that are source of their owner (isSource).
const srcFiles = (root, files) => files.filter((f) => isSource(root, f));

// sha256 of the paths and bytes of `tests` ∪ `source`, in byte order.
export function subjectFingerprint(root, { tests = [], source = [] } = {}) {
  const hash = createHash("sha256");
  for (const rel of [...new Set([...tests, ...source])].sort(byBytes)) {
    let bytes = Buffer.alloc(0);
    try {
      bytes = readFileSync(join(root, rel));
    } catch {
      bytes = Buffer.alloc(0);
    }
    hash.update(`${rel}\0`);
    hash.update(bytes);
    hash.update("\0");
  }
  return hash.digest("hex");
}

// One subject built from its runnable test files (byte order): what `subjects` prints for it —
// `{ subject, pkg, tests, source, fingerprint }` (AC-1) — plus `support`, the files outside `src/` its
// tests import directly, which a proof stands on (AC-17) but the picker's fingerprint does not read.
function subjectOfTests(root, subject, tests) {
  const source = new Set();
  const support = new Set();
  for (const t of tests) {
    const named = siblingSource(root, t);
    if (named) source.add(named);
    const direct = directImports(root, t).files;
    const inSrc = new Set(srcFiles(root, direct));
    for (const f of direct) (inSrc.has(f) ? source : support).add(f);
  }
  const own = (set) => [...set].filter((f) => !tests.includes(f)).sort(byBytes);
  const sources = own(source);
  return { subject, pkg: ownerOf(root, tests[0]).id, tests, source: sources, fingerprint: subjectFingerprint(root, { tests, source: sources }), support: own(support) };
}

// The subjects of the target with a runnable test: `[{ subject, pkg, tests, source, fingerprint }]`.
export function listSubjects(root, target) {
  const bySubject = new Map();
  for (const test of targetTestFiles(root, target)) {
    const subject = subjectOf(test);
    bySubject.set(subject, [...(bySubject.get(subject) ?? []), test]);
  }
  return [...bySubject]
    .sort((a, b) => byBytes(a[0], b[0]))
    .map(([subject, tests]) => {
      const s = subjectOfTests(root, subject, tests);
      return { subject: s.subject, pkg: s.pkg, tests: s.tests, source: s.source, fingerprint: s.fingerprint };
    });
}

// The place of `subject` in the item's `target`: a file of the subject's name that the target holds.
// The listing (subjectFiles) is the runnable test files on disk in this place, and the picker (`plan`)
// refuses a line whose file lies outside it — so a line `plan` accepts is never `outside the target` later.
function subjectPlace(subject, target) {
  const inTarget = targetMatcher(target);
  return (file) => subjectOf(file) === subject && inTarget(file);
}

// The one listing of a subject's files every reader uses — `plan` records its fingerprint, `stage
// tests` compares it (AC-14), `prove`, `witness` and `check` stand on it (AC-17, AC-18, AC-20): the
// subject as `subjects` lists it for the item's `target` (AC-1), never a wider set of the same name.
// `{ …, support }` (see subjectOfTests); null when the target holds no runnable test of it.
function subjectFiles(root, subject, target) {
  const tests = targetTestFiles(root, target).filter(subjectPlace(subject, target));
  return tests.length ? subjectOfTests(root, subject, tests) : null;
}

// ------------------------------------------------------------------ candidate risk (AC-2, AC-3)

// The tenancy floor over `path + title`: a word starting with a tenancy word, `403` not followed
// by a digit, the words `perm`/`perms`, or a tenancy word (spaces dropped) at a camelCase boundary.
// Case-blind except for the camelCase boundary, which needs a lower-case letter before the capital.
// A project adds its own words (its tenant key, its phrasing) in gated.config.json `tenancyWords`.
const caseBlind = (s) => [...s].map((c) => `[${c.toLowerCase()}${c.toUpperCase()}]`).join("");
export const TENANCY_WORDS = ["accountid", "other account", "permiss", "tenant", "forbidden"];
const tenancyRes = new Map();
function tenancyRegexes(words) {
  const key = words.join("\n");
  if (!tenancyRes.has(key)) {
    const radicals = [...new Set(words.map((w) => w.replace(/\s+/g, "")))];
    tenancyRes.set(key, {
      word: new RegExp(`\\b(?:${words.map(escapeRe).join("|")})`),
      camel: new RegExp(
        [...radicals.map((r) => `${r[0].toUpperCase()}${caseBlind(r.slice(1))}`), `P${caseBlind("erm")}(?:${caseBlind("s")})?(?![a-z])`].map((p) => `[a-z]${p}`).join("|"),
      ),
    });
  }
  return tenancyRes.get(key);
}

export function tenancyMatch(text, extra = []) {
  const t = String(text ?? "");
  const lower = t.toLowerCase();
  const { word, camel } = tenancyRegexes([...TENANCY_WORDS, ...extra]);
  return word.test(lower) || /\b403(?!\d)/.test(lower) || /\bperms?\b/.test(lower) || camel.test(t);
}

// Why the test file `file` is a risk candidate regardless of the test inside it: its named source,
// a file it imports directly, or an import that cannot be resolved; null when none applies.
function fileRiskReason(root, file, isRisk) {
  const named = siblingSource(root, file);
  if (named && isRisk(named)) return "named source";
  const direct = directImports(root, file);
  if (srcFiles(root, direct.files).some((f) => isRisk(f))) return "direct import";
  return direct.unresolved ? "unresolved import" : null;
}

// `{ risk, why }` of a candidate: `{ root, file, title }` for a test, `{ root, file, harness }` for a
// harness line (risk when any test of `file` is, or the support file itself carries an axis).
export function candidateRisk({ root, file, title, harness } = {}) {
  const isRisk = riskReader(root);
  const words = root ? loadConfig(root).tenancyWords : [];
  const fileWhy = fileRiskReason(root, file, isRisk);
  const yes = (why) => ({ risk: true, why });
  if (typeof harness !== "string") {
    if (fileWhy) return yes(fileWhy);
    return tenancyMatch(`${file} ${title ?? ""}`, words) ? yes("tenancy pattern") : { risk: false, why: null };
  }
  if (fileWhy) return yes(fileWhy);
  let source = "";
  try {
    source = readFileSync(join(root, file), "utf8");
  } catch {
    source = "";
  }
  for (const name of testNames(source, file).statics) if (tenancyMatch(`${file} ${name}`, words)) return yes("tenancy pattern");
  return isRisk(harness) ? yes("risk support") : { risk: false, why: null };
}


// ------------------------------------------------------------------ scope section

const SCOPE_HEADING = L("heading.retireScope");
const TARGET_LINE = new RegExp(`^${reEsc(L("label.target"))}:\\s*\`([^\`]+)\`$`);

// The scope as shown: only `Target:` is read; an `L-n` line (the old flow's batch) is a problem of its own.
// A line inside an HTML comment or a fenced block is neither.
export function parseScope(doc) {
  const problems = [];
  const section = sectionsOf(visibleText(doc), SCOPE_HEADING);
  if (!section.length) return { target: null, problems: ["no scope section"] };
  let target = null;
  for (const raw of section[0].split("\n")) {
    const line = raw.trim();
    const scoped = line.match(TARGET_LINE);
    if (scoped) target = scoped[1];
    else if (/^- \*\*L-/.test(line) && !problems.includes(OLD_FLOW)) problems.push(OLD_FLOW);
  }
  if (!target) problems.unshift("scope without target");
  return { target, problems };
}

// ------------------------------------------------------------------ AC-8 approval questions

// The question whose answer approves the plan of a retire (the answer hook rebuilds it from the tree
// at answer time, so `wf` and the hook share this builder).
const short = (hash) => String(hash).slice(0, 8);

export function planQuestionFor(state, doc, root = findRoot(process.cwd())) {
  return {
    question: `Approve the retirement plan of ${state.slug}${waiverClause(state, root)}? (fingerprint ${short(rowsFingerprint(doc))})`,
    approve: "Approve plan",
    reject: "Revise plan",
  };
}

// The door of the question: a retire in `specs`, with its doc.
function retireSpecsRefusal(state, doc) {
  if (!state) return "no active item";
  if (state.stage !== "specs" || state.type !== "retire")
    return `the plan is only approved in specs of a /retire (this ${state.type} is at '${state.stage}')`;
  if (!doc) return `the retire doc ${state.artifacts?.doc ?? ""} does not exist`;
  return null;
}


// The plan of the doc with the "empty" verdict of `parsePlan` lifted out of its problems: an empty plan
// is a state of its own (AC-10.4, AC-13), not a problem. `{ entries, problems, empty }`.
export function planOf(doc) {
  const plan = parsePlan(doc);
  const problems = plan.problems.filter((p) => p !== "empty plan");
  return { entries: plan.entries, problems, empty: !plan.entries.length && !problems.length };
}

// The subjects of the target no `plan` call has read yet (AC-10.5), in byte order.
export function unreadSubjects(root, state) {
  const ev = readEvidenceFile(root, state?.slug);
  const read = typeof ev === "string" ? {} : ev.subjects ?? {};
  return listSubjects(root, state.retireScope)
    .map((s) => s.subject)
    .filter((s) => !Object.hasOwn(read, s))
    .sort(byBytes);
}

// Whether the plan is the old flow's (`## Retirement scope` with L-n lines, or batch evidence).
export function oldFlowOf(root, state, doc) {
  const old = oldFlowProblem(doc);
  if (old) return old;
  const ev = readEvidenceFile(root, state?.slug);
  return isObj(ev) && isObj(ev.batches) && Object.keys(ev.batches).length ? OLD_FLOW : null;
}

// Why the plan cannot be put to the user yet; null = ask. The one question of a retire (AC-10): in
// this order — the door, the old flow, the plan's problems, an empty plan, a subject not read, a line
// outside the target, the published page. The OKF bundle and the interview lock are checked by the caller.
export function planQuestionRefusal(state, doc, { root = findRoot(process.cwd()) } = {}) {
  const door = retireSpecsRefusal(state, doc);
  if (door) return door;
  const old = oldFlowOf(root, state, doc);
  if (old) return old;
  const plan = planOf(doc);
  if (plan.problems.length) return `plan has a problem: ${plan.problems[0]}`;
  if (plan.empty) return "empty plan: nothing to approve";
  const unread = unreadSubjects(root, state);
  if (unread.length) return `subject not picked: ${unread[0]}`;
  const inTarget = targetMatcher(state.retireScope);
  const outside = plan.entries.find((e) => !inTarget(e.file));
  if (outside) return `${outside.id}: outside the target`;
  if (!hasPublished(doc, L("heading.publishedPlan")))
    return `publish the plan page and link it in '## ${L("heading.publishedPlan")}' of ${state.artifacts?.doc ?? "the item doc"} before asking`;
  return null;
}

// ------------------------------------------------------------------ AC-7 plan lines

const SPEC_HEADING = L("heading.specs");
const TEST_FILE = /\.(?:spec|test|db-spec|e2e-spec)\.[cm]?[jt]sx?$/;
const SUPPORT_FILE = /\.[cm]?[jt]sx?$/;
// classifyPath reads a repo-relative path by the path alone; any root resolves it.
const PATH_ROOT = resolve("/");
// Where a harness may sit: a test-support or package source path (classifyPath), or a plain file of
// the test file's own owner outside its source and vendor dirs (a root owner's `test/helpers/…`).
function harnessPlace(root, testFile, harness) {
  const cls = classifyPath(PATH_ROOT, harness);
  if (cls === "test" || cls === "src") return true;
  if (cls !== "other" || harness.split("/").some((seg) => VENDOR_DIRS.has(seg))) return false;
  const owner = ownerOf(root, testFile);
  return Boolean(owner && ownerOf(root, harness)?.dir === owner.dir && !isSource(root, harness));
}
// `[^\n\r]`, never `.`: see NOMINATION_REST (U+2028 and U+2029 are text inside a line).
const ORIGIN_RISK = "(nominated|found) · risk: (yes|no)$";
// `delete` / `combine`: ` · <reason> · covered by <cover> · <origin> · risk: <risk>`.
const PLAN_TAIL = new RegExp(`^ · ([^\\n\\r]+?) · covered by ([^\\n\\r]*) · ${ORIGIN_RISK}`);
// `harness`: ` · <reason> · <origin> · risk: <risk>` (a hand-written ` · covered by …` lands in the reason).
const HARNESS_TAIL = new RegExp(`^ · ([^\\n\\r]+?) · ${ORIGIN_RISK}`);
// The closed list of reasons and the action each one asks for (AC-9).
const PLAN_REASONS = new Map([
  ["duplicate", "delete"],
  ["subsumed", "delete"],
  ["same branch, other data", "combine"],
  ["repeated setup", "harness"],
]);

// `` `file` › `title`, `file` › `title` `` as `file › title` keys, or null when the text is anything else.
function readCoverKeys(text) {
  const keys = [];
  let s = text;
  for (;;) {
    const ft = readFileTitle(s);
    if (!ft) return null;
    keys.push(`${ft.file}${SEP}${ft.title}`);
    if (ft.rest === "") return keys;
    if (!ft.rest.startsWith(", ")) return null;
    s = ft.rest.slice(2);
  }
}
const PLAN_HEAD = /^- \*\*(P-[^*\s]*)\*\*([^\n\r]*)$/;

// The plan is the section the approval fingerprints (rowsFingerprint reads the first exact
// `## Specifications`); a second section of that name would run lines nobody approved.
const planSection = (doc) => (sectionLines(doc, SPEC_HEADING) ?? []).join("\n");

export function parsePlan(doc) {
  const problems = [];
  const entries = [];
  const heads = String(doc ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .filter((l) => new RegExp(`^##\\s+${escapeRe(SPEC_HEADING)}\\s*$`).test(l)).length;
  if (heads > 1) problems.push(`repeated section: ## ${SPEC_HEADING}`);
  const body = planSection(doc);
  const seenId = new Set();
  const byKey = new Map();
  let lines = 0;
  for (const raw of body.split("\n")) {
    const line = raw.trimEnd();
    const head = line.match(PLAN_HEAD);
    if (!head) {
      // A P-n bullet the format cannot read is a problem, never a line skipped in silence.
      if (line.trim().startsWith("- **P-")) {
        lines += 1;
        problems.push(`${line.trim().slice(0, 40)}: line out of format`);
      }
      continue;
    }
    lines += 1;
    const id = head[1];
    if (!/^P-[1-9]\d*$/.test(id)) {
      problems.push(`${id}: invalid number`);
      continue;
    }
    if (seenId.has(id)) {
      problems.push(`${id} repeated`);
      continue;
    }
    seenId.add(id);
    const bad = (why) => problems.push(`${id}: ${why}`);
    if (!head[2].startsWith(" — ")) {
      bad("line out of format");
      continue;
    }
    const rest = head[2].slice(3);
    const cut = rest.indexOf(" · ");
    const actionText = (cut === -1 ? rest : rest.slice(0, cut)).trim();
    let action = null;
    let group = null;
    let harness = "";
    let file = "";
    let title = "";
    let tail = null;
    if (/^harness `/.test(actionText) || /^harness\b/.test(actionText)) {
      action = "harness";
      const h = rest.startsWith("harness ") ? readCodeSpan(rest, 8) : null;
      if (!h) {
        bad("line out of format");
        continue;
      }
      harness = h.text;
      let after = rest.slice(h.end);
      if (after.startsWith(" · `")) {
        const f = readCodeSpan(after, 3);
        if (!f) {
          bad("line out of format");
          continue;
        }
        file = f.text;
        after = after.slice(f.end);
      }
      tail = after.match(HARNESS_TAIL);
      if (!file) {
        bad("harness without a test file");
        continue;
      }
      // `harness is not a support file` (the class the tests-stage guard gives the path, R-1) is a
      // check of `plan` (AC-6), after the file checks: this reader only parses the line.
    } else {
      if (actionText === "delete") action = "delete";
      else {
        const g = actionText.match(/^combine (G-[1-9]\d*)$/);
        if (g) {
          action = "combine";
          group = g[1];
        } else {
          bad(`unknown action: ${actionText}`);
          continue;
        }
      }
      const m = cut === -1 ? null : readFileTitle(rest.slice(cut + 3));
      if (!m) {
        bad("line out of format");
        continue;
      }
      file = m.file;
      title = m.title;
      tail = m.rest.match(PLAN_TAIL);
    }
    if (!tail) {
      bad("line out of format");
      continue;
    }
    let reason = "";
    let covers = [];
    let origin = "";
    let risk = "";
    if (action === "harness") {
      [, reason, origin, risk] = tail;
      if (reason.includes(" · covered by ")) {
        bad("cover does not match the action");
        continue;
      }
    } else {
      let cover = "";
      [, reason, cover, origin, risk] = tail;
      if (!PLAN_REASONS.has(reason)) {
        bad("reason not in the list");
        continue;
      }
      if (PLAN_REASONS.get(reason) !== action) {
        bad("action does not match the reason");
        continue;
      }
      if (action === "combine") {
        if (cover !== group) {
          bad("cover does not match the action");
          continue;
        }
        covers = [group];
      } else {
        covers = readCoverKeys(cover);
        if (!covers) {
          bad("cover does not match the action");
          continue;
        }
      }
    }
    if (action === "harness" && !PLAN_REASONS.has(reason)) {
      bad("reason not in the list");
      continue;
    }
    if (action === "harness" && PLAN_REASONS.get(reason) !== action) {
      bad("action does not match the reason");
      continue;
    }
    if (!TEST_FILE.test(file)) {
      bad("not a test file");
      continue;
    }
    // The same protections as the nominations, by the path (a db-spec, an e2e-spec, a vendor dir):
    // the lane never measures such a file, so no proof could ever cover its line.
    const shielded = retireProtection({ file });
    if (shielded) {
      bad(`protected: ${shielded}`);
      continue;
    }
    if (action !== "harness") {
      const key = `${file}${SEP}${title}`;
      if (byKey.has(key)) {
        bad(`same test as ${byKey.get(key)}`);
        continue;
      }
      byKey.set(key, id);
    }
    entries.push({ id, action, group, file, title, harness, reason, covers, origin, risk });
  }
  if (!lines) problems.push("empty plan");
  const groups = new Map();
  for (const e of entries) if (e.action === "combine") groups.set(e.group, [...(groups.get(e.group) ?? []), e]);
  const dropped = new Set();
  for (const [g, list] of [...groups].sort((a, b) => byBytes(a[0], b[0]))) {
    if (list.length < 2) problems.push(`${g}: combine needs at least two tests`);
    else if (new Set(list.map((e) => e.file)).size > 1) problems.push(`${g}: combine across different files`);
    else continue;
    for (const e of list) dropped.add(e.id);
  }
  // `all` keeps the lines of a group the checks above dropped: `prove` judges what the tree holds.
  return { entries: entries.filter((e) => !dropped.has(e.id)), problems, all: entries };
}

// ------------------------------------------------------------------ paths

export function retireEvidencePath(root) {
  return join(stateDir(root), "retire-evidence.json");
}

// ------------------------------------------------------------------ stubs of the later runs

// The `<file>:<line>` pairs covered before and not after: sets per file, no tolerance, byte order.
export function coverageLoss(before, after) {
  const out = [];
  for (const [file, lines] of Object.entries(isObj(before) ? before : {})) {
    const kept = new Set(Array.isArray(after?.[file]) ? after[file] : []);
    for (const line of lines ?? []) if (!kept.has(line)) out.push(`${file}:${line}`);
  }
  return [...new Set(out)].sort(byBytes);
}

// What the witness proves: the retired test fails with the patch while the rest of the batch passes.
export function witnessVerdict({ proposed, applies, retiredFails, restFails } = {}) {
  if (!proposed) return "no witness";
  if (!applies) return "not reproduced";
  return retiredFails && !restFails ? "witness" : "not reproduced";
}

const REFUSED_PATH = "refused: invalid path";
const REFUSED_LINK = "refused: symbolic link";
const WITNESS_LIMIT_MS = 20 * 60000;
const REFUSED_BATCH ="refused: outside the batch";

// Why a patch may not touch `path` (repo-relative); null when it may. `batchFiles` is the batch's source.
export function witnessPathProblem(root, path, batchFiles) {
  const p = typeof path === "string" ? path : "";
  const parts = p.split("/");
  if (!p || p.startsWith("/") || /^[A-Za-z]:/.test(p) || p.includes("\\") || p.includes("\0") || parts.some((x) => x === ".." || x === "." || x === ""))
    return REFUSED_PATH;
  let cur = root;
  for (const part of parts) {
    cur = join(cur, part);
    try {
      if (lstatSync(cur).isSymbolicLink()) return REFUSED_LINK;
    } catch {
      break;
    }
  }
  if (TEST_FILE.test(p) || !(batchFiles ?? []).includes(p)) return REFUSED_BATCH;
  return null;
}

// Every path a unified diff names, as the working tree sees it (`a/` and `b/` stripped). A path spelled
// in a form `git apply -p1` would read differently from what is checked comes back as "\0" (invalid).
function patchPaths(text) {
  const out = [];
  const strip = (raw) => {
    if (raw === "/dev/null") return;
    if (raw.startsWith('"') || !/^[ab]\//.test(raw)) out.push(raw.startsWith("/") ? raw : "\0");
    else out.push(raw.slice(2));
  };
  for (const line of String(text).split("\n")) {
    let m;
    if ((m = line.match(/^diff --git a\/(.*) b\/(.*)$/))) out.push(m[1], m[2]);
    else if ((m = line.match(/^(?:---|\+\+\+) ([^\t]*)/))) strip(m[1]);
    else if ((m = line.match(/^(?:rename|copy) (?:from|to) (.*)$/))) out.push(m[1]);
  }
  return [...new Set(out)];
}

// ------------------------------------------------------------------ AC-18 retireProblems

const SHA_RE = /^[0-9a-f]{40,64}$/;
const HARNESS_REGISTRY = ".claude/test-harness.json";
const VALID_VERDICTS = new Set(["no witness", "not reproduced"]);

// The files of the diff against the base, working tree included: path → "A" | "M" | "D" (a rename is a
// delete plus an add). null when git cannot say.
function diffAgainst(root, deps, base) {
  const tracked = deps.git(root, ["diff", "--name-status", "--no-renames", "-z", base]);
  const fresh = deps.git(root, ["ls-files", "-z", "--others", "--exclude-standard"]);
  if (tracked.status !== 0 || fresh.status !== 0) return null;
  const changes = new Map();
  const parts = tracked.stdout.split("\0");
  for (let i = 0; i + 1 < parts.length; i += 2) {
    if (!parts[i]) break;
    changes.set(parts[i + 1], parts[i][0] === "A" ? "A" : parts[i][0] === "D" ? "D" : "M");
  }
  for (const f of fresh.stdout.split("\0")) {
    if (!f) continue;
    if (!changes.has(f)) changes.set(f, "A");
    else if (changes.get(f) === "D") {
      // Not in the index (deleted by a commit) but back on disk: it is a change only if it differs from the base.
      const old = deps.git(root, ["show", `${base}:${f}`]);
      if (old.status === 0 && old.stdout === currentText(root, f)) changes.delete(f);
      else changes.set(f, "M");
    }
  }
  return changes;
}

// The evidence file read for `slug`: the parsed evidence, "missing" or "unreadable".
function readEvidenceFile(root, slug) {
  const file = retireEvidencePath(root);
  if (!existsSync(file)) return "missing";
  try {
    const ev = JSON.parse(readFileSync(file, "utf8"));
    return isObj(ev) && ev.slug === slug && (ev.batches === undefined || isObj(ev.batches)) && isObj(ev.verdicts) && Array.isArray(ev.kept) ? ev : "unreadable";
  } catch {
    return "unreadable";
  }
}

// cascade-cheap-model-first (the cheap-model-first cascade) AC-7: `wf.mjs cascade witness` routed `pid` to the Opus — the
// verdict recorded so far (the Sonnet's attempt) no longer settles the candidate: `check` owes its
// witness again until `witness` records a new verdict (which rewrites the entry, flag and all).
// With no verdict recorded yet the route came before the Sonnet's attempt was judged: the verdict
// `witness` records next is that attempt's, so the entry is marked `escalateNext` and that verdict
// lands escalated too — only the one after it settles. Written the way `witness` writes its verdict
// (editEvidence), so the mark sits in the very evidence that next verdict is recorded into.
// Returns whether an existing verdict was marked (false: the next one will be).
export function escalateWitness(root, slug, pid) {
  let marked = false;
  editEvidence(root, slug, (ev) => {
    const v = Object.hasOwn(ev.verdicts, pid) ? ev.verdicts[pid] : null;
    marked = isObj(v) && typeof v.verdict === "string";
    ev.verdicts[pid] = marked ? { ...v, escalated: true } : { escalateNext: true };
  });
  return marked;
}

// AC-19: what justifies a weakening hit of a retire. Returns `(hit, oldText) → string | null`: for a
// removed test or assertion (`hit.line` counts in the old version of the file) that sits inside the
// block of a candidate of the approved plan — `retired by the plan: P-n` (`G-n` for a merged
// group). A line of one row of a `.each` table touches that row's test; any other line of the call
// touches every test the call makes, and each of them must be a candidate. A candidate that stayed
// (`kept`), a harness line, a skip, a call whose names the lane cannot spell out and anything else is
// not justified.
export function retireJustifier(root, state) {
  const rel = state?.artifacts?.doc;
  const doc = rel && existsSync(join(root, rel)) ? readFileSync(join(root, rel), "utf8") : "";
  const { entries } = parsePlan(doc);
  const ev = readEvidenceFile(root, state?.slug);
  const kept = new Set(typeof ev === "string" ? [] : ev.kept.map((k) => k?.id));
  let read = { text: null };
  return (hit, oldText, newText) => {
    if (hit.kind !== "test-removed" && hit.kind !== "assertion-removed") return null;
    if (!Number.isInteger(hit.line)) return null;
    const text = String(oldText ?? "");
    if (read.text !== text) read = { text, calls: callModel(text), lineOf: lineReader(text) };
    const { calls, lineOf } = read;
    for (const c of calls) {
      if (!c.tests || hit.line < lineOf(c.start) || hit.line > lineOf(c.end)) continue;
      const rows = c.own.rows ?? [];
      const shared = !rows.length || hit.line <= lineOf(c.own.lb) || hit.line >= lineOf(c.own.rb);
      const mine = shared ? [] : rows.map((r, i) => (hit.line >= lineOf(r.start) && hit.line <= lineOf(r.end) ? i : -1)).filter((i) => i >= 0);
      const touched = mine.length ? c.tests.filter((t) => mine.includes(t.row)) : c.tests;
      const found = touched.map((t) => entries.find((x) => x.action !== "harness" && x.file === hit.path && x.title === t.name));
      if (!found.length || found.some((e) => !e)) return null;
      const merged = [...new Set(found.filter((e) => e.action === "combine").map((e) => e.group))];
      if (typeof newText === "string" && merged.length === 1 && found.every((e) => e.group === merged[0])) {
        // The group's table sits in the old text; the group is back when every member is kept and the
        // new text carries each member's block of the base.
        const members = entries.filter((x) => x.action === "combine" && x.group === merged[0]);
        const present = new Set(callModel(newText).flatMap((nc) => (nc.tests ?? []).map((t) => t.name)));
        if (members.every((m) => present.has(m.title))) {
          const baseOld = baseText(root, retireDeps, baseRef(root, retireDeps), hit.path) ?? "";
          const was = testsOf(baseOld).blocks;
          const is = testsOf(newText).blocks;
          const whole = members.every((m) => was.has(m.title) && is.get(m.title) === was.get(m.title));
          return whole && members.every((m) => kept.has(m.id)) ? `merge undone: ${merged[0]}` : null;
        }
      }
      if (found.some((e) => kept.has(e.id))) return null;
      return `retired by the plan: ${[...new Set(found.map((e) => (e.action === "combine" ? e.group : e.id)))].join(", ")}`;
    }
    return null;
  };
}

// offset → its 1-based line in `text`.
function lineReader(text) {
  const starts = [0];
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return (offset) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

// AC-20: the retire facts of the summary, read from the evidence and the plan lines — `null` when the
// evidence is absent or unreadable. Counts by action (`delete` → retired, `combine` → merged, `harness`),
// each without the candidates the evidence lists as `kept`; `kept` carries `id` and `reason` only.
// The test lines before and after: the sum of the proved subjects' own counts, the item's top-level
// pair when no subject carries one.
function testLinesOf(ev, number) {
  const own = Object.values(isObj(ev.subjects) ? ev.subjects : {})
    .map((s) => s?.testLines)
    .filter((t) => isObj(t));
  if (own.length) return { before: own.reduce((sum, t) => sum + number(t.before), 0), after: own.reduce((sum, t) => sum + number(t.after), 0) };
  return { before: number(ev.testLines?.before), after: number(ev.testLines?.after) };
}

export function retireFacts(root, state, doc) {
  let ev = readEvidenceFile(root, state?.slug);
  // AC-13: an empty plan that jumped to docs reads no subject, so no evidence may exist: zero facts.
  if (ev === "missing" && state?.retireEmpty) ev = { subjects: {}, kept: [], testLines: {} };
  if (typeof ev === "string") return null;
  const lines = new Map();
  for (const raw of planSection(doc).split("\n")) {
    const m = raw.match(/^- \*\*(P-[1-9]\d*)\*\*\s+—\s+(delete|combine\s+G-[1-9]\d*|harness)\b/);
    if (m && !lines.has(m[1])) lines.set(m[1], m[2].split(/\s/)[0]);
  }
  const kept = ev.kept.filter((k) => isObj(k) && typeof k.id === "string").map((k) => ({ id: k.id, reason: String(k.reason ?? "") }));
  const isKept = new Set(kept.map((k) => k.id));
  const count = (action) => [...lines].filter(([id, a]) => a === action && !isKept.has(id)).length;
  const number = (n) => (Number.isFinite(n) ? n : 0);
  // The item's Stryker spend: one line per run in the `@spent.json` of its slug, in every owner.
  const spent = ownerDirs(root).flatMap((p) => {
    try {
      return spentOf(root, p, state?.slug);
    } catch {
      return [];
    }
  });
  return {
    approved: lines.size,
    subjects: isObj(ev.subjects) ? Object.keys(ev.subjects).length : 0,
    strykerRuns: spent.length,
    strykerMinutes: round2(spent.reduce((sum, x) => sum + x.minutes, 0)),
    retired: count("delete"),
    merged: count("combine"),
    harness: count("harness"),
    kept,
    testLines: testLinesOf(ev, number),
  };
}

const OLD_FLOW = "item of the old flow (L-n batches): restart the item";

// What a proof of `subject` stands on (AC-17): its test files, every file they import directly — the
// source and the support outside `src/` alike — and the files of its harness lines. `listed` is
// `subjectFiles(root, subject, <the item's target>)` read now.
function proofTree(root, subject, entries, listed) {
  const harness = entries.filter((e) => e.action === "harness" && harnessSafe(root, e.harness)).map((e) => e.harness);
  return subjectFingerprint(root, { tests: listed?.tests ?? [...new Set(entries.map((e) => e.file))], source: [...(listed?.source ?? []), ...(listed?.support ?? []), ...harness] });
}

// AC-14: the subjects of the plan whose files are not those the picker read — no fingerprint recorded
// by `plan`, or one that no longer matches. `[{ subject, ids }]`, in byte order of the subject.
// `target` is the item's target (the one `plan` listed the subject in).
export function staleSubjects(root, entries, evidence, target = readState(root)?.retireScope) {
  const bySubject = new Map();
  for (const e of entries ?? []) bySubject.set(subjectOf(e.file), [...(bySubject.get(subjectOf(e.file)) ?? []), e.id]);
  const out = [];
  for (const [subject, ids] of [...bySubject].sort((a, b) => byBytes(a[0], b[0]))) {
    const recorded = evidence?.subjects?.[subject]?.fingerprint;
    const now = subjectFiles(root, subject, target)?.fingerprint;
    if (typeof recorded !== "string" || recorded !== now) out.push({ subject, ids });
  }
  return out;
}

// What the diff of a retire against its base says about R-2 and the proof (AC-18): every problem, in
// byte order. Reads the repository through `deps.git`; never writes.
export function retireProblems(root, state, deps = retireDeps) {
  const mb = deps.git(root, ["merge-base", "HEAD", "refs/heads/development"]);
  const base = mb.status === 0 && SHA_RE.test(mb.stdout.trim()) ? mb.stdout.trim() : null;
  if (!base) return ["base not found"];
  const changes = diffAgainst(root, deps, base);
  if (!changes) return ["base not found"];
  const rel = state?.artifacts?.doc;
  const doc = rel && existsSync(join(root, rel)) ? readFileSync(join(root, rel), "utf8") : "";
  const plan = parsePlan(doc);
  const approved = new Set(plan.entries.filter((e) => e.action !== "harness").map((e) => `${e.file}${SEP}${e.title}`));
  const harnessFiles = new Set(plan.entries.filter((e) => e.action === "harness").map((e) => e.file));
  const harnessPaths = new Set(plan.entries.filter((e) => e.action === "harness").map((e) => e.harness));
  const units = planUnits(plan.entries);
  const problems = new Set();
  let outsideDocs = false;
  const ev = readEvidenceFile(root, state?.slug);
  const kept = new Set(isObj(ev) ? ev.kept.map((k) => k?.id) : []);
  // A file of the plan with a line out of `kept` (a harness line too) still has a candidate out.
  const candidateOut = (file) => plan.entries.some((e) => e.file === file && !kept.has(e.id));

  for (const [file, st] of [...changes].sort((a, b) => byBytes(a[0], b[0]))) {
    if (file.startsWith("docs/")) continue;
    outsideDocs = true;
    if (file === HARNESS_REGISTRY) continue;
    if (classifyPath(root, file) !== "test") {
      problems.add(`outside the lane: ${file}`);
      continue;
    }
    if (!TEST_FILE.test(file)) {
      if (!harnessPaths.has(file)) problems.add(`outside the plan: ${file}`);
      continue;
    }
    // With no candidate of the file out, the file is the base byte for byte (restore leaves it so).
    if (!candidateOut(file)) {
      const was = st === "A" ? null : deps.git(root, ["show", `${base}:${file}`]).stdout ?? "";
      const is = st === "D" ? null : currentText(root, file);
      if (was !== is) problems.add(`differs from the base with no candidate out: ${file}`);
    }
    if (st === "A") {
      problems.add(`outside the plan: ${file}`);
      continue;
    }
    const before = deps.git(root, ["show", `${base}:${file}`]).stdout ?? "";
    const now = st === "D" ? "" : currentText(root, file);
    if (testCount(before, file) > 0 && (st === "D" || testCount(now, file) === 0)) problems.add(`empty test file: ${file}`);
    // Every test by its key (a `.each` row is a test of its own); a call whose names cannot be
    // spelled out is compared whole, by the family of names it makes.
    const was = testsOf(before);
    const is = testsOf(now);
    const inNow = presence(now, file);
    const inBase = presence(before, file);
    const outside = (name) => !approved.has(`${file}${SEP}${name}`);
    const planned = (re) => plan.entries.some((e) => e.action !== "harness" && e.file === file && re.test(e.title));
    // A group of the plan merged here: the one test that replaces it is the group's, not a new one;
    // any other new test of the file is still outside the plan.
    const merged = units.filter((u) => u.kind === "group" && u.file === file && unitOut(before, now, u).length > 0);
    const replacing = mergedReplacements(before, now, merged, inNow, inBase);
    for (const [name, block] of was.blocks) {
      if (!inNow(name)) {
        if (outside(name)) problems.add(`outside the plan: ${file}${SEP}${name}`);
      } else if (!harnessFiles.has(file) && is.blocks.get(name) !== block && outside(name)) problems.add(`outside the plan: ${file}${SEP}${name}`);
    }
    for (const name of is.blocks.keys()) {
      if (!inBase(name) && outside(name) && !replacing.names.has(name)) problems.add(`outside the plan: ${file}${SEP}${name}`);
    }
    for (const [family, o] of was.opaque) {
      const n = is.opaque.get(family);
      if (n?.block === o.block || (n && harnessFiles.has(file)) || planned(o.re)) continue;
      problems.add(`outside the plan: ${file}${SEP}${o.label}`);
    }
    for (const [family, o] of is.opaque) {
      if (!was.opaque.has(family) && !replacing.families.has(family) && !planned(o.re)) problems.add(`outside the plan: ${file}${SEP}${o.label}`);
    }
  }

  // A candidate of the plan present with the block of the base and not in `kept` was never put through
  // the proof: it owes a verdict or a restore, whether or not its file changed (AC-4).
  {
    for (const e of plan.entries) {
      if (kept.has(e.id) || e.action === "harness") continue;
      const before = deps.git(root, ["show", `${base}:${e.file}`]);
      if (before.status !== 0 || !presentIn(before.stdout, e.file, e.title)) continue;
      const unit = units.find((u) => u.members.includes(e));
      if (!unitOut(before.stdout, currentText(root, e.file), unit).includes(e)) problems.add(`${e.id}: in the plan, present and not kept`);
    }
  }
  // Evidence of the old flow (batches) is never taken for the new one.
  if (isObj(ev) && isObj(ev.batches) && Object.keys(ev.batches).length) problems.add(OLD_FLOW);
  // Nothing but docs changed: there is nothing to prove, so no evidence is owed.
  if (!outsideDocs) return [...problems].sort(byBytes);
  if (typeof ev === "string") {
    problems.add(`evidence ${ev}`);
    return [...problems].sort(byBytes);
  }
  // Per subject: when a test file of the subject (or a harness line's file) changed, the proof must be
  // of the tree as it stands — its test files, the support they import and the harness files.
  const subjectsOfPlan = new Map();
  for (const e of plan.entries) subjectsOfPlan.set(subjectOf(e.file), [...(subjectsOfPlan.get(subjectOf(e.file)) ?? []), e]);
  for (const [subject, entries] of [...subjectsOfPlan].sort((a, b) => byBytes(a[0], b[0]))) {
    const listed = subjectFiles(root, subject, state?.retireScope);
    const harness = entries.filter((e) => e.action === "harness" && harnessSafe(root, e.harness)).map((e) => e.harness);
    const files = new Set([...(listed?.tests ?? entries.map((e) => e.file)), ...harness]);
    const edited = [...changes.keys()].some((f) => files.has(f) || (TEST_FILE.test(f) && subjectOf(f) === subject));
    // A subject whose every line the evidence keeps has nothing to prove (its tests are back).
    const owed = entries.some((e) => !ev.kept.some((k) => k?.id === e.id));
    if (edited && owed && ev.subjects?.[subject]?.proof?.tree !== proofTree(root, subject, entries, listed)) problems.add(`subject ${subject} has no proof of the current tree`);
  }
  // A candidate out of the tree — removed, gutted or merged (unitOut), or a harness line applied (its
  // test file differs from the base, as verify reads it) — and not put back owes the judge's verdict.
  // A candidate the evidence keeps whose test is not in the tree: the tree and the evidence disagree.
  for (const e of plan.entries) {
    if (kept.has(e.id) && e.action !== "harness" && !presentIn(currentText(root, e.file), e.file, e.title)) problems.add(`${e.id}: kept but not in the tree`);
  }
  for (const e of plan.entries) {
    if (kept.has(e.id) || changes.get(e.file) !== "M") continue;
    let gone = true;
    if (e.action !== "harness") {
      const before = deps.git(root, ["show", `${base}:${e.file}`]).stdout ?? "";
      if (!presentIn(before, e.file, e.title)) continue;
      const unit = units.find((u) => u.members.includes(e));
      gone = unitOut(before, currentText(root, e.file), unit).includes(e);
    }
    // A verdict escalated to the Opus (escalateWitness) is owed again, as before any witness; an
    // entry marked `escalateNext` holds no verdict yet, so it is owed as well.
    const v = ev.verdicts[e.id];
    if (gone && (!VALID_VERDICTS.has(v?.verdict) || v?.escalated === true)) problems.add(`no refutation: ${e.id}`);
  }
  return [...problems].sort(byBytes);
}

// R-2: the tests that replace the merged `groups` of a file. Per group, none when the merged test
// kept the title of a member; else the one new call of `now` (a test the base never named, or a
// family of names the base never had) nearest to where the group's first member stood — right after
// the last call the base has byte for byte that came before that member — the earlier one on a tie.
// A call stands for one group only. Returns the names and the opaque families of those calls.
function mergedReplacements(before, now, groups, inNow, inBase) {
  const names = new Set();
  const families = new Set();
  for (const c of pickMerged(before, now, groups, inNow, inBase).values()) {
    if (c.tests) for (const t of c.tests) names.add(t.name);
    else families.add(c.family);
  }
  return { names, families };
}

// The index in the base calls `B` of the first member of `u` (B.length when the base names none).
const firstIndex = (B, u) => Math.min(B.length, ...u.members.map((m) => B.findIndex((c) => c.tests?.some((t) => t.name === m.title))).filter((i) => i >= 0));

// The call of `now` each merged group of `groups` stands for (see `mergedReplacements`): group → call.
function pickMerged(before, now, groups, inNow, inBase) {
  const picks = new Map();
  if (!groups.length) return picks;
  const B = callModel(before);
  const C = callModel(now);
  const isNew = newCallOf(before, inBase);
  const slots = new Map();
  B.forEach((c, i) => slots.set(c.slice, [...(slots.get(c.slice) ?? []), i]));
  // The base index of each call of `now` kept byte for byte (-1: none), the copies taken in order.
  const anchor = C.map((c) => slots.get(c.slice)?.shift() ?? -1);
  const taken = new Set();
  for (const u of [...groups].sort((x, y) => firstIndex(B, x) - firstIndex(B, y))) {
    if (u.members.some((m) => inNow(m.title))) continue;
    const first = firstIndex(B, u);
    let place = 0;
    anchor.forEach((bi, k) => {
      if (bi >= 0 && bi < first) place = k + 1;
    });
    let pick = -1;
    let best = Infinity;
    C.forEach((c, k) => {
      if (taken.has(k) || anchor[k] >= 0 || !isNew(c)) return;
      const distance = k >= place ? k - place : place - 1 - k;
      if (distance < best) {
        best = distance;
        pick = k;
      }
    });
    if (pick < 0) continue;
    taken.add(pick);
    picks.set(u, C[pick]);
  }
  return picks;
}

// call → whether a call of a file is new against the base `before`: a test the base never named, or a
// family of names the base never had.
function newCallOf(before, inBase) {
  const baseFamilies = new Set(testsOf(before).opaque.keys());
  return (c) => (c.tests ? c.tests.some((t) => !inBase(t.name)) : !baseFamilies.has(c.family));
}

// The words of `s`: its runs of letters and digits.
const wordsOf = (s) => s.match(/[\p{L}\p{N}]+/gu) ?? [];

// word → the one test of the base calls `B` whose name has it; a word two names share is no one's.
function ownedWords(B) {
  const owner = new Map();
  for (const c of B) {
    for (const t of c.tests ?? []) for (const w of wordsOf(t.name)) owner.set(w, owner.has(w) && owner.get(w) !== t.name ? null : t.name);
  }
  return owner;
}

// Which of the file's `groups` each call of `now` stands for, by what it names — never by where it stands
// (R-1). A call points at the members whose exact title it renders and at those whose own word
// (`ownedWords`) its strings carry. Pointing at the members of one group only, it is that group's: its
// own call when the base does not have it byte for byte and it renders a member's title or carries a word
// of every member; the kept block of a member (`kept`) when it is the base block of a member it names.
// Else it is no group's. → [{ call, group, kept, pointed }], in the order of `now`.
function callGroups(before, now, groups) {
  const B = callModel(before);
  const owner = ownedWords(B);
  const baseSlices = new Set(B.map((c) => c.slice));
  const { literal } = lexCode(now);
  return callModel(now).map((call) => {
    const named = new Set((call.tests ?? []).map((t) => t.name));
    const worded = new Set(wordsOf(literal.slice(call.start, call.end + 1)).map((w) => owner.get(w)));
    const pointed = groups.filter((u) => u.members.some((m) => named.has(m.title) || worded.has(m.title)));
    const u = pointed.length === 1 ? pointed[0] : null;
    const names = u !== null && u.members.some((m) => named.has(m.title));
    const kept = baseSlices.has(call.slice);
    const own = u !== null && !kept && (names || u.members.every((m) => worded.has(m.title)));
    return { call, group: own || (kept && names) ? u : null, kept, pointed };
  });
}

// What `restore` puts back for each group of `outs` (the merged groups of the file still out), `groups`
// being every group of the file and `target` the unit restored (its own calls are claimed and dropped):
// the group's own calls (`callGroups`); with none, the kept base block of a member it names, as long as
// no call no group claims could be the group's — a new one, or a changed one that points at the group;
// with neither, the one such call when it is new, points at no other group and no other group, `target`
// included, lacks a call of its own. → { calls: group → its calls in the order of `now` (none: not
// found), unsure: the groups some call of `now` could be and no call is certainly }.
function mergedCalls(before, now, groups, outs, target, inBase) {
  const ties = callGroups(before, now, groups);
  const isNew = newCallOf(before, inBase);
  const own = (u) => ties.filter((t) => t.group === u && !t.kept).map((t) => t.call);
  const lacking = [...outs, target].filter((u) => u.kind === "group" && !own(u).length);
  const calls = new Map();
  const unsure = [];
  for (const u of outs) {
    const kept = ties.filter((t) => t.group === u && t.kept).map((t) => t.call);
    const rivals = ties.filter((t) => t.group === null && (isNew(t.call) || (!t.kept && t.pointed.includes(u))));
    const [only] = rivals;
    if (own(u).length) calls.set(u, own(u));
    else if (!rivals.length) calls.set(u, kept);
    else if (!kept.length && lacking.length === 1 && rivals.length === 1 && isNew(only.call) && only.pointed.every((g) => g === u)) calls.set(u, [only.call]);
    else unsure.push(u);
  }
  return { calls, unsure };
}

// ------------------------------------------------------------------ I/O (retireDeps)

const repoRel = (root, abs) => toPosix(relative(root, abs));

// The test files (repo-relative) the Stryker may run: those whose current text does not read a source
// file as text (such a guard fails on the instrumented source). `excluded` are the ones left out.
// A file that cannot be read stays in `tests`: the Stryker then fails and the measurement says why.
export function strykerTestSet(root, files) {
  const tests = [];
  const excluded = [];
  for (const f of [...new Set(files ?? [])].sort(byBytes)) {
    let text = null;
    try {
      text = readFileSync(join(root, f), "utf8");
    } catch {
      text = null;
    }
    (text !== null && readsSourceAsText(text) ? excluded : tests).push(f);
  }
  return { tests, excluded };
}

// node's own runner (`node --test`), started by the lane: the env of the child drops what would make it
// a child of an outer `node --test` (its events would go to that runner, not to the lane).
function nodeTestEnv() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_V8_COVERAGE;
  return env;
}
const nodeNamed = (pattern) => (pattern ? [`--test-name-pattern=${pattern}`] : []);

// The repo-relative files and covered lines of an lcov report (`SF:` + `DA:<line>,<count>`).
export function lcovLines(text, root, pkgDir) {
  const lines = {};
  let file = null;
  for (const raw of String(text ?? "").split("\n")) {
    const line = raw.trim();
    if (line.startsWith("SF:")) file = repoRel(root, resolve(pkgDir, line.slice(3)));
    else if (line === "end_of_record") file = null;
    else if (file !== null && line.startsWith("DA:")) {
      const [n, count] = line.slice(3).split(",").map(Number);
      if (Number.isInteger(n) && count > 0) (lines[file] ??= new Set()).add(n);
    }
  }
  const out = {};
  for (const f of Object.keys(lines).sort(byBytes)) out[f] = [...lines[f]].sort((a, b) => a - b);
  return { files: Object.keys(out), lines: out };
}

// The reporter of a node test run: one JSON line `{ numFailedTests, failed }` — `failed` the full name
// (ancestor titles and title, joined by a space, as Jest's `fullName`) of every failed test, no suite.
const NODE_REPORTER = `export default async function* (source) {
  const stacks = new Map();
  const failed = [];
  for await (const ev of source) {
    const d = ev.data ?? {};
    const stack = stacks.get(d.file) ?? [];
    stacks.set(d.file, stack);
    if (ev.type === "test:start") {
      stack.length = d.nesting;
      stack[d.nesting] = d.name;
    } else if (ev.type === "test:fail" && d.details?.type !== "suite") {
      failed.push([...stack.slice(0, d.nesting), d.name].join(" "));
    }
  }
  yield JSON.stringify({ numFailedTests: failed.length, failed }) + "\\n";
}
`;

// A coverage run of `tests` (package-relative) with the package's own runner: the repo-relative
// source files they touch. `{ unavailable: true }` when the package has no runner installed.
async function runCoverage(root, entry, tests, slot, opts = {}) {
  const pkgDir = join(root, entry.dir);
  const jest = join(pkgDir, "node_modules", "jest", "bin", "jest.js");
  const vitest = join(pkgDir, "node_modules", "vitest", "vitest.mjs");
  const tmp = mkdtempSync(join(tmpdir(), "retire-cov-"));
  try {
    const covDir = join(tmp, "coverage");
    const named = opts.pattern ? ["-t", opts.pattern] : [];
    if (entry.runner === "node") {
      const lcov = join(tmp, "coverage.lcov");
      const args = ["--test", "--experimental-test-coverage", "--test-reporter=lcov", `--test-reporter-destination=${lcov}`, ...nodeNamed(opts.pattern), ...tests];
      const r = await slot.run(process.execPath, args, { cwd: pkgDir, env: nodeTestEnv(), ...(opts.timeoutMs ? { timeout: opts.timeoutMs } : {}) });
      if (r.status !== 0) return { error: `coverage run exited ${r.status ?? r.signal}` };
      if (!existsSync(lcov)) return { error: "coverage run without a report" };
      return lcovLines(readFileSync(lcov, "utf8"), root, pkgDir);
    }
    let args;
    if ((entry.runner === "jest" || entry.runner === "jest-esm") && existsSync(jest)) {
      args = [...(entry.runner === "jest-esm" ? ["--experimental-vm-modules"] : []), jest, "--ci", "--coverage", "--coverageReporters=json", `--coverageDirectory=${covDir}`, ...named, "--runTestsByPath", ...tests];
    } else if (entry.runner === "vitest" && existsSync(vitest)) {
      args = [vitest, "run", "--coverage.enabled=true", "--coverage.provider=v8", "--coverage.reporter=json", `--coverage.reportsDirectory=${covDir}`, ...named, ...tests];
    } else return { unavailable: true };
    const r = await slot.run(process.execPath, args, { cwd: pkgDir, ...(opts.timeoutMs ? { timeout: opts.timeoutMs } : {}) });
    if (r.status !== 0) return { error: `coverage run exited ${r.status ?? r.signal}` };
    const file = join(covDir, "coverage-final.json");
    if (!existsSync(file)) return { error: "coverage run without a report" };
    const files = [];
    const lines = {};
    for (const [f, c] of Object.entries(JSON.parse(readFileSync(file, "utf8")))) {
      const covered = Object.entries(c.s ?? {}).filter(([, n]) => n > 0);
      if (!covered.length) continue;
      const rel = repoRel(root, resolve(pkgDir, f));
      files.push(rel);
      lines[rel] = [...new Set(covered.map(([id]) => c.statementMap?.[id]?.start?.line).filter(Number.isInteger))].sort((a, b) => a - b);
    }
    return { files: files.sort(byBytes), lines };
  } catch (e) {
    return { error: `coverage run unreadable: ${e.message}` };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// What a Stryker dry run (`--dryRunOnly`: instrument, run the tests once) says for the estimate
// (AC-5): { mutants, testSeconds, concurrency }, or null when it names no mutant count. The counts
// come from Stryker's own log lines; a report the run wrote stands in for the instrumenter's line,
// and the run's wall time, in whole seconds, for the initial test run's.
function dryRunEstimate(log, reportAbs, wallMs) {
  const text = String(log ?? "").split(`${String.fromCharCode(27)}[`).map((part, i) => (i ? part.replace(/^[0-9;]*m/, "") : part)).join("");
  let mutants = null;
  const instrumented = text.match(/Instrumented \d+ source file\(s\) with (\d+) mutant\(s\)/);
  if (instrumented) mutants = Number(instrumented[1]);
  else if (existsSync(reportAbs)) {
    try {
      const files = JSON.parse(readFileSync(reportAbs, "utf8")).files;
      mutants = Object.values(isObj(files) ? files : {}).reduce((t, f) => t + (Array.isArray(f?.mutants) ? f.mutants.length : 0), 0);
    } catch {
      mutants = null;
    }
  }
  if (mutants === null) return null;
  const initial = text.match(/Initial test run succeeded\. Ran \d+ tests in .*?\(net (\d+) ms, overhead (\d+) ms\)/);
  const testSeconds = initial ? (Number(initial[1]) + Number(initial[2])) / 1000 : Math.floor(wallMs / 1000);
  const runners = text.match(/(\d+) test runner process\(es\)/);
  return { mutants, testSeconds, concurrency: runners ? Number(runners[1]) : 1 };
}

// Stryker perTest over `mutate` (package-relative), the report at `reportRel` (package-relative,
// under reports/mutation/dedupe/<slug>/ — never the gate's path). The in-place targets are backed
// up where gate-mutate looks for them and put back if Stryker leaves one behind. `dryRun`: the same
// run with `--dryRunOnly` — { estimate } instead of { report } (AC-5).
async function runMutation(root, entry, { tests, mutate, reportRel, timeoutMs, dryRun = false }, slot) {
  if (!Array.isArray(tests) || tests.length === 0) return { error: "no test for Stryker" };
  // Stryker has no runner for node's own `node --test`: a risk candidate there is kept (measurement failed).
  if (entry.runner === "node") return { error: "Stryker does not run node:test" };
  const pkgDir = join(root, entry.dir);
  const reportAbs = join(pkgDir, reportRel);
  const logAbs = `${reportAbs.replace(/\.json$/, "")}.stryker.log`;
  rmSync(reportAbs, { force: true });
  mkdirSync(dirname(reportAbs), { recursive: true });
  // `mutate` items may be `<file>:<a>-<b>` ranges: the source copy is by the range's file.
  const mutateFiles = [...new Set(mutate.map((f) => f.replace(/:\d+-\d+$/, "")))];
  const before = new Map(mutateFiles.filter((f) => existsSync(join(pkgDir, f))).map((f) => [f, readFileSync(join(pkgDir, f), "utf8")]));
  const dirty = [...before].filter(([, text]) => text.includes("stryMutAct_")).map(([f]) => f);
  if (dirty.length) return { error: "target still instrumented by Stryker" };
  const backup = join(pkgDir, BACKUP);
  mkdirSync(dirname(backup), { recursive: true });
  writeFileSync(backup, JSON.stringify(Object.fromEntries(before)));
  const tmp = mkdtempSync(join(tmpdir(), "retire-stryker-"));
  try {
    const config = join(tmp, "stryker.retire.config.mjs");
    const base = pathToFileURL(join(pkgDir, "stryker.config.mjs")).href;
    writeFileSync(
      config,
      `import base from ${JSON.stringify(base)};\n` +
        'export default {\n  ...base,\n  coverageAnalysis: "perTest",\n  disableBail: true,\n' +
        `  jsonReporter: { ...(base.jsonReporter ?? {}), fileName: ${JSON.stringify(reportRel)} },\n};\n`,
    );
    const args = ["run", config, "--mutate", mutate.join(","), "--disableBail", "--coverageAnalysis", "perTest", ...(dryRun ? ["--dryRunOnly", "--logLevel", "info"] : [])];
    // GATED_ENGINE: where the package's stryker.config.mjs loads stryker-gate-options.mjs from.
    const env = { ...strykerChildEnv(process.env, { GATE_MUTATE_TESTS: JSON.stringify(tests), GATE_MUTATE_FILES: JSON.stringify([...before.keys()]) }), ...engineEnv() };
    const t0 = Date.now();
    const r = await slot.run(join(pkgDir, "node_modules", ".bin", "stryker"), args, { cwd: pkgDir, env, ...(timeoutMs ? { timeout: timeoutMs } : {}) });
    const wallMs = Date.now() - t0;
    for (const name of readdirSync(pkgDir)) if (/^stryker-setup-\d+\.js$/.test(name)) rmSync(join(pkgDir, name), { force: true });
    let left = 0;
    for (const [f, text] of before) {
      const abs = join(pkgDir, f);
      if (!existsSync(abs) || readFileSync(abs, "utf8") !== text) {
        writeFileSync(abs, text);
        left += 1;
      }
    }
    // The log follows the exit alone, before any outcome returns: a failed run leaves the tail of its
    // output, a run that exits 0 removes the log of an earlier one.
    const failed = r.status !== 0;
    if (failed) {
      const tail = (text) => String(text ?? "").replace(/\n$/, "").split("\n").slice(-200).join("\n");
      const body = Buffer.from(`${tail(r.stdout)}\n${tail(r.stderr)}\n`);
      writeFileSync(logAbs, body.length > 64 * 1024 ? body.subarray(body.length - 64 * 1024) : body);
    } else rmSync(logAbs, { force: true });
    const logged = failed ? ` (log: ${repoRel(root, logAbs)})` : "";
    if (left) return { error: `Stryker left ${left} mutated source file(s): restored${logged}` };
    if (failed) return { error: `Stryker exited ${r.status ?? r.signal}${logged}` };
    if (dryRun) {
      const estimate = dryRunEstimate(r.stdout, reportAbs, wallMs);
      rmSync(reportAbs, { force: true });
      return estimate ? { estimate } : { error: "dry run without a mutant count" };
    }
    if (!existsSync(reportAbs)) return { error: "Stryker without a report" };
    try {
      return { report: JSON.parse(readFileSync(reportAbs, "utf8")) };
    } catch {
      return { error: "Stryker report unreadable" };
    }
  } finally {
    rmSync(backup, { force: true });
    rmSync(tmp, { recursive: true, force: true });
  }
}

function git(root, args) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

// The `fullName` of every test with status `failed` in a runner report (Jest and Vitest JSON), or null
// when the report has no such list. Kept in memory only.
export function failedTitles(report) {
  const results = report?.testResults;
  if (!Array.isArray(results)) return null;
  const names = [];
  for (const file of results) {
    for (const a of Array.isArray(file?.assertionResults) ? file.assertionResults : []) {
      if (a?.status !== "failed") continue;
      const name = typeof a.fullName === "string" ? a.fullName : [...(Array.isArray(a.ancestorTitles) ? a.ancestorTitles : []), a.title].join(" ");
      names.push(name);
    }
  }
  return names;
}

// A run of `tests` (package-relative) with the package's own runner, optionally only the tests whose
// full name matches `pattern`: { status, failed (the runner's own count of failed tests, or null),
// timedOut } — `{ unavailable: true }` when the package has no runner installed.
async function runTests(root, entry, { tests, pattern, timeoutMs }, slot) {
  const pkgDir = join(root, entry.dir);
  const jest = join(pkgDir, "node_modules", "jest", "bin", "jest.js");
  const vitest = join(pkgDir, "node_modules", "vitest", "vitest.mjs");
  const tmp = mkdtempSync(join(tmpdir(), "retire-run-"));
  try {
    const out = join(tmp, "out.json");
    const named = pattern ? ["-t", pattern] : [];
    if (entry.runner === "node") {
      const reporter = join(tmp, "reporter.mjs");
      writeFileSync(reporter, NODE_REPORTER);
      const args = ["--test", `--test-reporter=${pathToFileURL(reporter).href}`, `--test-reporter-destination=${out}`, ...nodeNamed(pattern), ...tests];
      const t0 = Date.now();
      const r = await slot.run(process.execPath, args, { cwd: pkgDir, env: nodeTestEnv(), ...(timeoutMs ? { timeout: timeoutMs } : {}) });
      const timedOut = Boolean(r.timedOut) || (r.status !== 0 && Boolean(timeoutMs) && Date.now() - t0 >= timeoutMs - 1000);
      let report = null;
      try {
        report = JSON.parse(readFileSync(out, "utf8"));
      } catch {
        report = null;
      }
      const failed = Number.isInteger(report?.numFailedTests) ? report.numFailedTests : null;
      const titles = Array.isArray(report?.failed) ? report.failed.map(String) : null;
      return { status: r.status, failed, timedOut, failedTitles: titles };
    }
    let args;
    if ((entry.runner === "jest" || entry.runner === "jest-esm") && existsSync(jest)) {
      args = [...(entry.runner === "jest-esm" ? ["--experimental-vm-modules"] : []), jest, "--ci", "--json", `--outputFile=${out}`, ...named, "--runTestsByPath", ...tests];
    } else if (entry.runner === "vitest" && existsSync(vitest)) {
      args = [vitest, "run", "--reporter=json", `--outputFile=${out}`, ...named, ...tests];
    } else return { unavailable: true };
    const t0 = Date.now();
    const r = await slot.run(process.execPath, args, { cwd: pkgDir, ...(timeoutMs ? { timeout: timeoutMs } : {}) });
    const timedOut = Boolean(r.timedOut) || (r.status !== 0 && Boolean(timeoutMs) && Date.now() - t0 >= timeoutMs - 1000);
    let failed = null;
    try {
      const n = JSON.parse(readFileSync(out, "utf8")).numFailedTests;
      failed = Number.isInteger(n) ? n : null;
    } catch {
      failed = null;
    }
    let titles = null;
    try {
      titles = failedTitles(JSON.parse(readFileSync(out, "utf8")));
    } catch {
      titles = null;
    }
    return { status: r.status, failed, timedOut, failedTitles: titles };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// `git apply` of the whole patch or of none of it (the tree is read by `-p1`: `a/` and `b/` stripped).
function applyPatch(root, text) {
  const r = spawnSync("git", ["apply", "--whitespace=nowarn", "-p1", "-"], { cwd: root, input: text, encoding: "utf8" });
  return { applied: r.status === 0 };
}

// The injection point of every function with I/O: tests replace it to run no Stryker, no runner.
export const retireDeps = {
  runMutation,
  runCoverage,
  runTests,
  applyPatch,
  git,
};

// ------------------------------------------------------------------ CLI

class Fail extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function readJson(file, what) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new Fail(2, `${what} unreadable: ${repoName(file)} (${e.code ?? "invalid JSON"})`);
  }
}
const repoName = (file) => file.split(sep).slice(-3).join("/");

function writeJsonAtomic(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, file);
}

// The active retire item: its state and its doc text.
function activeRetire(root) {
  const state = readState(root);
  if (!state || state.type !== "retire") throw new Fail(1, "no active retire item");
  let rel = state.artifacts?.doc;
  if (!rel || !existsSync(join(root, rel))) {
    const dir = join(root, "docs", "retires");
    const hit = existsSync(dir) ? readdirSync(dir).find((n) => n.endsWith(`-${state.slug}.md`)) : null;
    rel = hit ? `docs/retires/${hit}` : null;
  }
  if (!rel || !existsSync(join(root, rel))) throw new Fail(1, "retire doc does not exist");
  return { state, doc: readFileSync(join(root, rel), "utf8"), docRel: rel };
}

// ---- the item's spend: <owner dir>/reports/mutation/dedupe/<slug>/@spent.json of every owner

const spentFile = (root, pkg, slug) => join(root, pkg, DEDUPE_DIR, slug, "@spent.json");

function spentOf(root, pkg, slug) {
  const file = spentFile(root, pkg, slug);
  if (!existsSync(file)) return [];
  const list = readJson(file, "minute tally");
  if (!Array.isArray(list) || !list.every((s) => isObj(s) && Number.isFinite(s.minutes))) throw new Fail(2, "minute tally unreadable");
  return list;
}
const spentMinutes = (root, slug) => round2(ownerDirs(root).reduce((sum, p) => sum + spentOf(root, p, slug).reduce((t, x) => t + x.minutes, 0), 0));

function editSpent(root, pkg, slug, fn) {
  const file = spentFile(root, pkg, slug);
  withLockSync(`${file}.lock`, () => writeJsonAtomic(file, fn(spentOf(root, pkg, slug))));
}

// One run's line in the tally, written open before the run waits for its slot; `start` (inside the
// slot) starts its clock, `close` writes the minutes — also at exit, for a run preempted or killed.
function openSpent(root, pkg, slug, subject, command) {
  const line = { subject, command, minutes: 0, at: new Date().toISOString(), pid: process.pid };
  editSpent(root, pkg, slug, (list) => [...list, { ...line, open: true }]);
  let t0 = null;
  const close = () => {
    process.off("exit", atExit);
    const minutes = t0 === null ? 0 : round2((Date.now() - t0) / 60000);
    editSpent(root, pkg, slug, (list) => [...list.filter((s) => s.pid !== line.pid || s.at !== line.at), { ...line, minutes }]);
    return minutes;
  };
  const atExit = () => {
    try {
      close();
    } catch {
      process.stderr.write("retire: minutes not recorded\n");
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

// The package's Stryker run mark (gate-mutate's): another live run refuses this one.
function claimPackage(root, entry, refusal = (other) => `another live Stryker run in ${entry.id} (pid ${other.pid}): wait for it to finish; nothing was measured or recorded`) {
  const other = liveRuns(root, [entry])[0];
  if (other) throw new Fail(2, refusal(other));
  markRun(root, entry.id);
  const { restored, errors } = restoreDeadRuns(root, [entry]);
  if (errors.length) {
    unmarkRun(root, entry.id);
    throw new Fail(2, "backup of a dead run refused");
  }
  if (restored.length) process.stderr.write(`retire: a dead run left instrumented source — restored ${restored.join(", ")}\n`);
}

async function pretest(slot, root, entry) {
  const pkgDir = join(root, entry.dir);
  const json = existsSync(join(pkgDir, "package.json")) ? JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) : {};
  const cmd = json?.scripts?.pretest;
  if (typeof cmd !== "string" || !cmd.startsWith("node ")) return null;
  const { program, args } = commandProgram(cmd);
  const r = await slot.run(program, args, { cwd: pkgDir });
  return r.status === 0 ? null : `pretest exited ${r.status ?? r.signal}`;
}

// The report with every file key repo-relative (Stryker writes them relative to the package).
function repoReport(report, root, pkgDir) {
  if (!isObj(report)) return report;
  const fix = (k) => (k === "" ? k : repoRel(root, k.startsWith("/") ? k : join(pkgDir, k)));
  const remap = (o) => (isObj(o) ? Object.fromEntries(Object.entries(o).map(([k, v]) => [fix(k), v])) : o);
  return { ...report, files: remap(report.files), testFiles: remap(report.testFiles) };
}

// ------------------------------------------------------------------ AC-13..AC-17: verify, witness, restore

const REASONS = ["mutant no longer killed", "risk floor", "lost coverage", "witness", "criterion id would no longer be named", "skip added", "only added", "verification failed", "unowned loss", "gate", "stale plan", "measurement failed", "witness failed", "budget exhausted"];
const REASON_FORM = new RegExp(`^(?:${REASONS.map(escapeRe).join("|")})(?:: (.+))?$`, "u");

// The items a reason may cite after `: `, separated by `, ` (R-10): an id or a number (`P-2`, `m1`,
// `12`, `AC-3.a`), optionally with a count `(1 of 2)`; a path, optionally with `:line` or
// `:first-last`; a test key `<test file> › <title>`. Nothing else — no free text, no code.
const REASON_ID = /^(?:[A-Za-z]{1,4}-?\d+(?:\.[A-Za-z0-9_-]+)?|\d+)(?: \(\d+ of \d+\))?$/u;
const REASON_PATH = /^(?:[A-Za-z0-9_@+-][A-Za-z0-9_.@+-]*\/)*[A-Za-z0-9_@+-][A-Za-z0-9_.@+-]*\.[A-Za-z0-9]+(?::\d+(?:[-–]\d+)?)?$/u;
const REASON_KEY = /^((?:[A-Za-z0-9_@+-][A-Za-z0-9_.@+-]*\/)*[A-Za-z0-9_@+-][A-Za-z0-9_.@+-]*) › ([^`{};=\n\r]+)$/u;
const reasonItem = (item) => {
  if (REASON_ID.test(item) || REASON_PATH.test(item)) return true;
  const key = item.match(REASON_KEY);
  return Boolean(key && TEST_FILE.test(key[1]) && !/=>|\s$/.test(key[2]));
};

// Why a reason may not be written (closed list, then only ids, keys or paths); null = fine.
function reasonProblem(reason) {
  const m = String(reason ?? "").match(REASON_FORM);
  if (!m) return "reason not in the list";
  const tail = m[1];
  if (tail === undefined) return null;
  if (tail.length > 300 || !tail.split(", ").every(reasonItem)) return "reason not in the list";
  return null;
}

const emptyEvidence = (slug) => ({ slug, batches: {}, verdicts: {}, kept: [], testLines: {} });

function readEvidence(root, slug) {
  const file = retireEvidencePath(root);
  if (!existsSync(file)) return emptyEvidence(slug);
  const ev = readJson(file, "evidence");
  if (!(isObj(ev) && ev.slug === slug && Array.isArray(ev.kept) && isObj(ev.verdicts))) return emptyEvidence(slug);
  return isObj(ev.batches) ? ev : { ...ev, batches: {} };
}

// Read, changed by `fn` (evidence → void) and rewritten under the evidence's own mutex.
function editEvidence(root, slug, fn) {
  const file = retireEvidencePath(root);
  mkdirSync(dirname(file), { recursive: true });
  withLockSync(`${file}.lock`, () => {
    const ev = readEvidence(root, slug);
    fn(ev);
    writeJsonAtomic(file, ev);
  });
}

// The merge base with `development` (the version a retire edits from), else HEAD.
function baseRef(root, deps) {
  const r = deps.git(root, ["merge-base", "HEAD", "refs/heads/development"]);
  const sha = r.status === 0 ? r.stdout.trim() : "";
  return /^[0-9a-f]{40,64}$/.test(sha) ? sha : "HEAD";
}
function baseText(root, deps, ref, file) {
  const r = deps.git(root, ["show", `${ref}:${file}`]);
  return r.status === 0 ? r.stdout : null;
}
const currentText = (root, file) => (existsSync(join(root, file)) ? readFileSync(join(root, file), "utf8") : "");

// The units a plan restores as one block: a test (`delete`), a group (`combine G-n`) or a harness line.
function planUnits(entries) {
  const units = [];
  const groups = new Map();
  for (const e of entries) {
    if (e.action === "harness") units.push({ id: e.id, kind: "harness", members: [e], file: e.file });
    else if (e.action === "combine") {
      let u = groups.get(e.group);
      if (!u) {
        u = { id: e.group, kind: "group", members: [], file: e.file };
        groups.set(e.group, u);
        units.push(u);
      }
      u.members.push(e);
    } else units.push({ id: e.id, kind: "single", members: [e], file: e.file });
  }
  return units;
}
const entryKey = (e) => (e.action === "harness" ? `${e.file}${SEP}harness ${e.harness}` : `${e.file}${SEP}${e.title}`);

// ---- the tests of a file: a key per test, a `.each` table spelled out row by row

// Whitespace and comments from `i` (never past `to`).
function skipBlank(text, i, to = text.length) {
  let k = i;
  while (k < to) {
    if (/\s/.test(text[k])) k++;
    else if (text.startsWith("//", k)) {
      const n = text.indexOf("\n", k);
      k = n === -1 || n >= to ? to : n + 1;
    } else if (text.startsWith("/*", k)) {
      const n = text.indexOf("*/", k + 2);
      if (n === -1 || n + 2 > to) return to;
      k = n + 2;
    } else break;
  }
  return k;
}

const STRING_ESCAPES = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", 0: "\0" };

// The plain string literal at `i` (quotes, or a template with no `${`): `{ value, end }` (end past the
// closing quote), else null — also for an escape this reader does not spell (`\u`, `\x`, octal).
function plainString(text, i) {
  const q = text[i];
  if (q !== "'" && q !== '"' && q !== "`") return null;
  let out = "";
  for (let k = i + 1; k < text.length; k++) {
    const c = text[k];
    if (c === q) return { value: out, end: k + 1 };
    if (c === "\\") {
      const n = text[k + 1];
      if (n === undefined || n === "u" || n === "x" || /[1-9]/.test(n) || (n === "0" && /\d/.test(text[k + 2] ?? ""))) return null;
      if (n === "\r") k += text[k + 2] === "\n" ? 2 : 1;
      else {
        if (n !== "\n") out += STRING_ESCAPES[n] ?? n;
        k++;
      }
      continue;
    }
    if (c === "\r" || (q !== "`" && c === "\n") || (q === "`" && c === "$" && text[k + 1] === "{")) return null;
    out += c;
  }
  return null;
}

const NUMBER_AT = /-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?(?![\w$.])/y;
const WORD_AT = /(true|false|null|undefined)(?![\w$])/y;
const WORDS = { true: true, false: false, null: null, undefined };

// One value of a `.each` table: a plain string, a number, true/false/null/undefined; else null.
function tableValue(text, i) {
  const s = plainString(text, i);
  if (s) return s;
  NUMBER_AT.lastIndex = i;
  const n = NUMBER_AT.exec(text);
  if (n) return { value: Number(n[0]), end: i + n[0].length };
  WORD_AT.lastIndex = i;
  const w = WORD_AT.exec(text);
  return w ? { value: WORDS[w[1]], end: i + w[0].length } : null;
}

// The table of a `.each(…)` call, between `from` and `to` (the parens): every row an array of
// values, or every row one value. `{ rows: [{ values, start, end }], open, close }` (the brackets),
// else null — a table read from a variable, an object row, a mixed or empty table.
function tableRows(text, from, to) {
  let i = skipBlank(text, from, to);
  if (text[i] !== "[") return null;
  const open = i;
  const rows = [];
  let kind = null;
  i++;
  for (;;) {
    i = skipBlank(text, i, to);
    if (i >= to) return null;
    if (text[i] === "]") break;
    const start = i;
    let values;
    if (text[i] === "[") {
      if (kind === "value") return null;
      kind = "array";
      values = [];
      i++;
      for (;;) {
        i = skipBlank(text, i, to);
        if (i >= to) return null;
        if (text[i] === "]") {
          i++;
          break;
        }
        const v = tableValue(text, i);
        if (!v) return null;
        values.push(v.value);
        i = skipBlank(text, v.end, to);
        if (text[i] === ",") i++;
        else if (text[i] !== "]") return null;
      }
    } else {
      if (kind === "array") return null;
      kind = "value";
      const v = tableValue(text, i);
      if (!v) return null;
      values = [v.value];
      i = v.end;
    }
    rows.push({ values, start, end: i });
    i = skipBlank(text, i, to);
    if (text[i] === ",") i++;
    else if (text[i] !== "]") return null;
  }
  if (!rows.length || skipBlank(text, i + 1, to) !== to) return null;
  return { rows, open, close: i };
}

// One value through a title placeholder, as both Jest and Vitest print it; null where they differ.
function placeholderText(kind, x) {
  if (Object.is(x, -0)) return null;
  if (kind === "s") return String(x);
  if (kind === "j") return x === undefined ? null : JSON.stringify(x);
  if (typeof x !== "number") return null;
  const n = kind === "i" ? parseInt(x) : kind === "f" ? parseFloat(x) : x;
  return Object.is(n, -0) ? null : String(n);
}

// The title of row `index` of a `.each` table (`%s %d %i %f %j`, one `%#`, one `%$`) — the name the
// runner gives the test; null for a title Jest and Vitest would not name alike.
function eachTitle(title, values, index) {
  if (/\$\d/.test(title)) return null;
  let slots = 0;
  const seen = { "#": 0, $: 0 };
  for (const m of title.matchAll(/%([\s\S]?)/g)) {
    if (!m[1] || !"sdifj#$".includes(m[1])) return null;
    if (m[1] in seen) seen[m[1]]++;
    else slots++;
  }
  if (seen["#"] > 1 || seen.$ > 1 || values.length < slots) return null;
  let v = 0;
  let bad = false;
  const out = title.replace(/%([sdifj#$])/g, (_, k) => {
    if (k === "#") return String(index);
    if (k === "$") return String(index + 1);
    const s = placeholderText(k, values[v++]);
    if (s === null) bad = true;
    return s ?? "";
  });
  return bad ? null : out;
}

function closeParen(masked, open) {
  let depth = 0;
  for (let i = open; i < masked.length; i++) {
    if (masked[i] === "(") depth++;
    else if (masked[i] === ")" && --depth === 0) return i;
  }
  return -1;
}

// One level of a test's name (a describe or the test): `{ names, rows: null }` for a literal
// title, `{ names, rows, lb, rb }` for a `.each` table the lane can spell, else null.
function levelOf(text, masked, c) {
  if (c.literal) return { names: [c.title], rows: null };
  if (!c.each) return null;
  const open = masked.indexOf("(", c.start);
  if (open === -1 || !/\.\s*each\s*$/.test(masked.slice(c.start, open))) return null;
  const close = closeParen(masked, open);
  if (close === -1) return null;
  const table = tableRows(text, open + 1, close);
  if (!table) return null;
  const at = skipBlank(text, close + 1);
  if (text[at] !== "(") return null;
  const title = plainString(text, skipBlank(text, at + 1));
  if (!title) return null;
  const names = table.rows.map((r, i) => eachTitle(title.value, r.values, i));
  if (names.some((n) => n === null)) return null;
  return { names, rows: table.rows, lb: table.open, rb: table.close };
}

const partsSource = (c) => c.parts.map((p) => (p.any ? "[\\s\\S]*?" : escapeRe(p.lit))).join("");
const MODEL_CACHE = new Map();

// Every test call of a file: its span and slice, its family (the regex of every name it can make)
// and chain, and `tests` — `{ name, block, row }` per test it makes (`row`: the index in its own
// `.each` table; `block`: what must not change for the test to be the same) — or null when some
// level of its name is not spelled out.
function callModel(text) {
  const hit = MODEL_CACHE.get(text);
  if (hit) return hit;
  const masked = maskCode(text);
  const out = [];
  for (const { call, chain } of testsWithChain(text)) {
    const levels = [...chain, call].map((c) => levelOf(text, masked, c));
    const own = levels.at(-1) ?? { rows: null };
    let tests = null;
    if (levels.every(Boolean)) {
      tests = [{ name: [], block: [], row: null }];
      levels.forEach((lv, k) => {
        const mine = k === levels.length - 1;
        tests = tests.flatMap((t) =>
          lv.names.map((n, i) => {
            const row = lv.rows ? text.slice(lv.rows[i].start, lv.rows[i].end) : null;
            let block = row === null ? [] : [row];
            if (mine) block = [lv.rows ? `${text.slice(call.start, lv.lb + 1)}\0${row}\0${text.slice(lv.rb, call.end + 1)}` : text.slice(call.start, call.end + 1)];
            return { name: [...t.name, n], block: [...t.block, ...block], row: mine && lv.rows ? i : null };
          }),
        );
      });
      tests = tests.map((t) => ({ name: t.name.join(" "), block: t.block.join("\0\0"), row: t.row }));
    }
    const family = [...chain, call].map(partsSource).join(" ");
    out.push({
      start: call.start,
      end: call.end,
      slice: text.slice(call.start, call.end + 1),
      family,
      familyRe: new RegExp(`^${family}$`),
      chainKey: chain.map(partsSource).join(" "),
      chainTitles: chain.every((c) => c.literal) ? chain.map((c) => c.title) : null,
      label: [...chain, call].map((c) => c.parts.map((p) => (p.any ? "…" : p.lit)).join("")).join(" "),
      own,
      tests,
      spelled: Boolean(tests) && levels.some((lv) => lv.rows),
    });
  }
  if (MODEL_CACHE.size >= 32) MODEL_CACHE.delete(MODEL_CACHE.keys().next().value);
  MODEL_CACHE.set(text, out);
  return out;
}

// name → block of every spelled test (a repeated name joins its blocks); the families of the calls
// spelled row by row; family → { label, block, re } of every call the lane cannot spell.
function testsOf(text) {
  const blocks = new Map();
  const spelled = [];
  const opaque = new Map();
  for (const c of callModel(text)) {
    if (c.tests) {
      for (const t of c.tests) blocks.set(t.name, blocks.has(t.name) ? `${blocks.get(t.name)}\0\0\0${t.block}` : t.block);
      if (c.spelled) spelled.push(c.familyRe);
    } else {
      const prev = opaque.get(c.family);
      opaque.set(c.family, { label: c.label, re: c.familyRe, block: prev ? `${prev.block}\0\0\0${c.slice}` : c.slice });
    }
  }
  return { blocks, spelled, opaque };
}

// `title => whether the file names that test`: a spelled test by its exact name (a `.each` row
// removed from its table is gone, though the template still matches it); anything else as the
// runner's name matching reads it.
function presence(text, file) {
  const { blocks, spelled } = testsOf(text);
  let names = null;
  return (title) => {
    if (blocks.has(title)) return true;
    if (spelled.some((re) => re.test(title))) return false;
    names ??= testNames(text, file);
    return nameMatches(title, names);
  };
}
const presentIn = (text, file, title) => presence(text, file)(title);

// The members of a unit out of `cur`: a member is out when the file no longer names it or its block
// changed — a test (`delete`) gutted under its title is out as a removed one is (R-3); for a group
// (`combine G-n`), every member as soon as one is out — the merged test replaces the whole group,
// even when it keeps the title of a member.
function unitOut(base, cur, u) {
  const now = presence(cur, u.file);
  const was = testsOf(base).blocks;
  const is = testsOf(cur).blocks;
  const out = (m) => !now(m.title) || (was.has(m.title) && is.get(m.title) !== was.get(m.title));
  if (u.kind !== "group") return u.members.filter(out);
  return u.members.some(out) ? u.members : [];
}

// The whole lines of a call when it stands alone on them, else just its span.
function lineBounds(text, call) {
  const start = text.lastIndexOf("\n", call.start - 1) + 1;
  const nl = text.indexOf("\n", call.end);
  const end = nl === -1 ? text.length : nl + 1;
  if (/^\s*$/.test(text.slice(start, call.start)) && /^[;,]?\s*$/.test(text.slice(call.end + 1, end))) return { start, end };
  return { start: call.start, end: call.end + 1 };
}

// `text` without the rows `drop` (indexes) of a table; null when no row would stay.
function withoutRows(text, rows, drop) {
  const keep = rows.map((_, i) => i).filter((i) => !drop.has(i));
  if (!keep.length) return null;
  let mid = "";
  keep.forEach((i, k) => {
    mid += text.slice(rows[i].start, rows[i].end);
    if (k < keep.length - 1) mid += text.slice(rows[i].end, rows[i + 1].start);
  });
  return text.slice(0, rows[0].start) + mid + text.slice(rows.at(-1).end);
}

// How many tests of the call model carry the exact name `title`.
const nameCount = (B, title) => B.reduce((n, c) => n + (c.tests?.filter((t) => t.name === title).length ?? 0), 0);

// A call spans whole lines when nothing else shares them.
const wholeLines = (call, b) => b.start < call.start || b.end > call.end + 1;

// `text` without the test `title`: its call, or its row when it shares a `.each` table. A call cut
// whole takes the blank line after it (else the one before) with it. null when it cannot be cut alone.
function cutTitle(text, title) {
  const hits = callModel(text).filter((c) => c.tests?.some((t) => t.name === title));
  if (hits.length !== 1) return null;
  const c = hits[0];
  if (c.tests.length > 1) {
    if (!c.own.rows || !c.chainTitles) return null;
    return withoutRows(text, c.own.rows, new Set([c.tests.find((t) => t.name === title).row]));
  }
  const b = lineBounds(text, c);
  let { start, end } = b;
  if (wholeLines(c, b)) {
    const after = /^\r?\n/.exec(text.slice(end));
    const before = /\n(\r?\n)$/.exec(text.slice(0, start));
    if (after) end += after[0].length;
    else if (before) start -= before[1].length;
  }
  return text.slice(0, start) + text.slice(end);
}

// `text` with the call of `title` replaced by the `calls` of `cur` (the block the current file has). null
// when the call shares its table with tests outside `allowed`, or the calls do not stand on their own.
function replaceTitleCall(text, title, allowed, calls, cur) {
  const hits = callModel(text).filter((c) => c.tests?.some((t) => t.name === title));
  if (hits.length !== 1 || !hits[0].tests.every((t) => allowed.has(t.name))) return null;
  const c = hits[0];
  const b = lineBounds(text, c);
  const bounds = calls.map((x) => lineBounds(cur, x));
  if (wholeLines(c, b) && calls.every((x, i) => wholeLines(x, bounds[i]))) {
    return text.slice(0, b.start) + calls.map((x, i) => cur.slice(bounds[i].start, bounds[i].end)).join("") + text.slice(b.end);
  }
  if (calls.length !== 1) return null;
  return text.slice(0, c.start) + calls[0].slice + text.slice(c.end + 1);
}

// `text` read the way JavaScript reads it: `code` keeps the code and blanks every string, template text,
// comment and regex — the `${…}` of a template is code, its own strings and templates read alike (where
// `maskCode` blanks the whole template); `literal` keeps only the text of the strings and templates. Both
// keep the length and the newlines of `text`.
function lexCode(text) {
  const code = [];
  const literal = [];
  const holes = []; // per open `${`, innermost last: the depth of the braces opened inside it
  let mode = null; // null (code) | "'" | '"' | "`" | "//" | "/*" | "re"
  let inClass = false;
  let prevIdx = -1;
  let prevLiteral = false;
  const put = (c, as) => {
    code.push(c === "\n" || as === "code" ? c : " ");
    literal.push(c === "\n" || as === "text" ? c : " ");
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const next = text[i + 1];
    if (mode === null) {
      if (c === "/" && (next === "/" || next === "*")) {
        mode = next === "/" ? "//" : "/*";
        put(c);
        put(next);
        i++;
      } else if (c === "'" || c === '"' || c === "`") {
        mode = c;
        put(c);
      } else if (c === "/" && regexCanStart(text, prevIdx, prevLiteral)) {
        mode = "re";
        inClass = false;
        put(c);
      } else if (c === "}" && holes.at(-1) === 0) {
        holes.pop();
        mode = "`";
        put(c);
      } else {
        if (holes.length && (c === "{" || c === "}")) holes[holes.length - 1] += c === "{" ? 1 : -1;
        if (!/\s/.test(c)) {
          prevIdx = i;
          prevLiteral = false;
        }
        put(c, "code");
      }
      continue;
    }
    if (mode === "//" || mode === "/*") {
      if (c === "\n" && mode === "//") mode = null;
      if (c === "*" && next === "/" && mode === "/*") {
        put(c);
        i++;
        mode = null;
      }
      put(text[i]);
      continue;
    }
    if (c === "\\") {
      put(c);
      if (next !== undefined) put(next);
      i++;
      continue;
    }
    if (c === "\n" && mode !== "`") {
      // A string or regex never spans lines: an unclosed one ends with the line (a regex: a misread division).
      mode = null;
      put(c);
      continue;
    }
    if (mode === "re") {
      if (c === "[") inClass = true;
      else if (c === "]") inClass = false;
      else if (c === "/" && !inClass) {
        mode = null;
        prevLiteral = true;
      }
      put(c);
      continue;
    }
    if (c === mode) {
      mode = null;
      prevLiteral = true;
      put(c);
    } else if (mode === "`" && c === "$" && next === "{") {
      holes.push(0);
      mode = null;
      prevIdx = i + 1;
      prevLiteral = false;
      put(c);
      put(next);
      i++;
    } else put(c, "text");
  }
  return { code: code.join(""), literal: literal.join("") };
}

// The names `text` declares outside its tests (imports, top-level and describe-level declarations):
// what a test call of the file may read from around it.
function outerNames(text) {
  const masked = lexCode(text).code.split("");
  for (const c of callModel(text)) masked.fill(" ", c.start, c.end + 1);
  const code = masked.join("");
  const names = new Set();
  const addAll = (s) => {
    for (const m of s.matchAll(/[A-Za-z_$][\w$]*/g)) names.add(m[0]);
  };
  for (const m of code.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
  for (const m of code.matchAll(/\b(?:const|let|var)\s*([{[][^=]*)=/g)) addAll(m[1]);
  for (const m of code.matchAll(/\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
  for (const m of code.matchAll(/\b(?:class|type|interface|enum)\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
  for (const m of code.matchAll(/\bimport\s+([^;]*?)\s*\bfrom\b/g)) addAll(m[1].replace(/[\w$]+\s+as\s+/g, "").replace(/\btype\b/g, ""));
  return names;
}

// The names the `calls` of `now` read that `now` declares outside its tests and `text` does not: a
// call put into `text` without them cannot run there. Sorted.
function missingNames(now, text, calls) {
  const declared = outerNames(now);
  const has = outerNames(text);
  const masked = lexCode(now).code;
  const out = new Set();
  for (const c of calls) {
    for (const m of masked.slice(c.start, c.end + 1).matchAll(/(?<![\w$])(?<!\.\s*)[A-Za-z_$][\w$]*/g)) {
      if (declared.has(m[0]) && !has.has(m[0])) out.add(m[0]);
    }
  }
  return [...out].sort(byBytes);
}

// The file `restore` leaves for `unit` (R-1, R-2): the base, less the candidates of the file still out
// — removed, gutted or merged, and not in `kept` — whose blocks come out of the base; what the current
// file has in their place (the block a gutted test keeps, the calls a group merged into, `mergedCalls`)
// goes where the candidate stood. With no other candidate out, the base itself. Refuses (Fail 1), with
// nothing written: a candidate that does not cut out of the base, a harness line of the file not yet
// put back, a group still out whose replacement the current file does not show or does not tell apart
// from another group's, a replacement that reads a name only the current file declares (AC-2: all but
// the units' blocks is the base) and one that would leave a title twice (R-1).
function restoredText(ctx, unit, base, cur) {
  const others = ctx.units.filter((u) => u.file === unit.file && u.id !== unit.id);
  const harness = others.find((u) => u.kind === "harness" && !u.members.every((m) => ctx.kept.has(m.id)));
  if (harness) throw new Fail(1, `restore refused: ${unit.id} shares the file with harness ${harness.id} out`);
  const now = cur ?? "";
  const outs = others.filter((u) => u.kind !== "harness" && !u.members.every((m) => ctx.kept.has(m.id)) && unitOut(base, now, u).length > 0);
  if (!outs.length) return base;
  const B = callModel(base);
  const C = callModel(now);
  const baseSlices = new Set(B.map((c) => c.slice));
  const where = `in ${unit.file}`;
  const refuse = (m) => new Fail(1, `restore refused: ${m.id} does not cut out ${where}`);
  for (const u of outs) for (const m of u.members) if (nameCount(B, m.title) !== 1) throw refuse(m);
  const groups = ctx.units.filter((u) => u.kind === "group" && u.file === unit.file);
  const { calls: merged, unsure } = mergedCalls(base, now, groups, outs.filter((u) => u.kind === "group"), unit, presence(base, unit.file));
  if (unsure.length) throw new Fail(1, `restore refused: ${unsure.map((u) => u.id).join(", ")} has no certain replacement ${where}`);
  let text = base;
  const puts = [];
  for (const u of outs) {
    const titles = new Set(u.members.map((m) => m.title));
    const calls = u.kind === "group" ? merged.get(u) : C.filter((c) => c.tests && !baseSlices.has(c.slice) && c.tests.some((t) => titles.has(t.name)));
    if (u.kind === "group" && !calls.length) throw new Fail(1, `restore refused: ${u.id} no replacement found ${where}`);
    const at = (m) => B.findIndex((c) => c.tests?.some((t) => t.name === m.title));
    const first = calls.length ? u.members.reduce((a, m) => (at(m) < at(a) ? m : a)) : null;
    for (const m of u.members) {
      if (m === first) continue;
      text = cutTitle(text, m.title);
      if (text === null) throw refuse(m);
    }
    if (first) puts.push({ u, m: first, titles, calls });
  }
  for (const { m, titles, calls } of puts) {
    text = replaceTitleCall(text, m.title, titles, calls, now);
    if (text === null) throw refuse(m);
  }
  const count = new Map();
  for (const c of callModel(text)) for (const t of c.tests ?? []) count.set(t.name, (count.get(t.name) ?? 0) + 1);
  for (const { u, calls } of puts) {
    const lacking = missingNames(now, text, calls);
    if (lacking.length) throw new Fail(1, `restore refused: ${u.id} depends on ${lacking.join(", ")} outside the base ${where}`);
    if (calls.some((c) => c.tests?.some((t) => count.get(t.name) > Math.max(1, nameCount(B, t.name))))) throw new Fail(1, `restore refused: ${u.id} repeats a title ${where}`);
  }
  return text;
}

// `path` swapped for `text` by a temporary of its directory renamed over it; no temporary is left.
function writeFileAtomic(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.retire-tmp`;
  try {
    writeFileSync(tmp, text);
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

const testCount = (text, file) => testTitlePaths(text, file)?.paths.length ?? 1;

// Every criterion id the full names (describe included) of a file carry.
function namedIds(text, file) {
  const read = testTitlePaths(text, file);
  if (!read) return new Set(testIds(text));
  const ids = new Set();
  for (const path of read.paths) for (const id of testIds(path.map((l) => (l.kind === "text" ? l.parts.map((p) => p ?? "").join("") : "")).join(" "))) ids.add(id);
  return ids;
}

// A harness path of the plan: repo-relative, inside the tree, no link on the way.
const harnessSafe = (root, path) => witnessPathProblem(root, path, [path]) === null;

// Put the units back: the file of a unit becomes what `restoredText` says (the base, or the base less
// the blocks of the candidates still out); the test file of a harness goes back to the base and the
// harness the base never had goes. A unit whose members are all in `kept` is left alone. Only the named
// unit comes back: one that cannot be put back alone is refused and nothing of it is written. Returns the
// `{ id, key, reason }` of every member put back now.
function restoreUnits(root, deps, ctx, list) {
  const done = [];
  for (const { unit, reason } of list) {
    const fresh = unit.members.filter((m) => !ctx.kept.has(m.id));
    if (!fresh.length) continue;
    const base = baseText(root, deps, ctx.ref, unit.file);
    if (base === null) throw new Fail(2, `base unreadable: ${unit.file}`);
    const abs = join(root, unit.file);
    const cur = existsSync(abs) ? readFileSync(abs, "utf8") : null;
    let next = base;
    if (unit.kind === "harness") {
      for (const m of unit.members) {
        if (harnessSafe(root, m.harness) && baseText(root, deps, ctx.ref, m.harness) === null) rmSync(join(root, m.harness), { force: true });
      }
    } else next = restoredText(ctx, unit, base, cur);
    if (next !== cur) writeFileAtomic(abs, next);
    for (const m of fresh) {
      ctx.kept.add(m.id);
      done.push({ id: m.id, key: entryKey(m), reason });
    }
  }
  return done;
}

function recordKept(root, slug, done) {
  editEvidence(root, slug, (ev) => {
    for (const d of done) if (!ev.kept.some((k) => k.id === d.id)) ev.kept.push({ id: d.id, key: d.key, reason: d.reason });
  });
}

// AC-14, on leaving `specs`: every line of a stale subject goes into `kept` as `stale plan`, the tree
// untouched. Returns what `staleSubjects` found, for the caller to list.
export function stalePlan(root, state, doc) {
  const { entries } = parsePlan(doc);
  const stale = staleSubjects(root, entries, readEvidence(root, state.slug), state.retireScope);
  const ids = new Set(stale.flatMap((s) => s.ids));
  if (ids.size) {
    editEvidence(root, state.slug, (ev) => {
      for (const e of entries) if (ids.has(e.id) && !ev.kept.some((k) => k.id === e.id)) ev.kept.push({ id: e.id, key: entryKey(e), reason: "stale plan" });
    });
  }
  return stale;
}

// ---- reading a Stryker report by mutant id (the location key can repeat; the id cannot)

function readMeasure(report) {
  const bad = () => {
    throw new Error("invalid report");
  };
  if (!isObj(report) || !isObj(report.files) || !isObj(report.testFiles)) bad();
  const byId = new Map();
  const kills = new Map();
  for (const [file, data] of Object.entries(report.testFiles)) {
    if (!isObj(data) || !Array.isArray(data.tests)) bad();
    for (const t of data.tests) {
      if (!isObj(t) || t.id === undefined || t.id === null || typeof t.name !== "string" || byId.has(String(t.id))) bad();
      const key = `${file}${SEP}${t.name}`;
      byId.set(String(t.id), key);
      kills.set(key, new Set());
    }
  }
  const mutants = new Map();
  const killers = new Map();
  for (const [file, data] of Object.entries(report.files)) {
    if (!isObj(data) || !Array.isArray(data.mutants)) bad();
    for (const mu of data.mutants) {
      if (!isObj(mu) || mu.id === undefined || mu.id === null || (mu.killedBy !== undefined && !Array.isArray(mu.killedBy))) bad();
      const ident = `${file}#${mu.id}`;
      const killed = mu.status === "Killed" ? (mu.killedBy ?? []).map((i) => byId.get(String(i)) ?? bad()) : [];
      mutants.set(ident, { id: String(mu.id), file, status: mu.status });
      killers.set(ident, new Set(killed));
      for (const t of killed) kills.get(t).add(ident);
    }
  }
  return { tests: new Set(kills.keys()), kills, mutants, killers };
}

async function restoreCommand(root, args, deps) {
  const target = args[0];
  if (!/^[PG]-[1-9]\d*$/.test(target ?? "")) throw new Fail(2, USAGE);
  const i = args.indexOf("--reason");
  if (i === -1 || !args[i + 1]) throw new Fail(1, "missing --reason <reason>");
  const problem = reasonProblem(args[i + 1]);
  if (problem) throw new Fail(1, problem);
  const { state, doc } = activeRetire(root);
  if (oldFlowProblem(doc)) throw new Fail(1, OLD_FLOW);
  const { entries } = parsePlan(doc);
  const units = planUnits(entries);
  const unit = units.find((u) => u.id === target || u.members.some((m) => m.id === target));
  if (!unit) throw new Fail(1, `${target} is not in the plan`);
  const ctx = { ref: baseRef(root, deps), units, kept: new Set(readEvidence(root, state.slug).kept.map((k) => k.id)) };
  const already = unit.members.filter((m) => ctx.kept.has(m.id)).map((m) => m.id);
  const done = restoreUnits(root, deps, ctx, [{ unit, reason: args[i + 1] }]);
  recordKept(root, state.slug, done);
  const out = { restored: done.map((d) => d.id), ...(already.length ? { alreadyKept: already } : {}) };
  return { code: 0, stdout: `${JSON.stringify(out, null, 2)}\n`, stderr: "" };
}

// ---- witness

// One journal per package: the witnesses of a package run one at a time (its run mark), those of two
// packages side by side, each over its own journal. `{ pid, pidStart, files: { rel: base64|null } }`.
const journalFile = (root, pkg) => join(stateDir(root), `witness-journal-${pkg === "." ? "@root" : pkg.replace(/[^A-Za-z0-9._-]/g, "_")}.json`);

function snapshotOf(root, rels) {
  const snap = new Map();
  for (const rel of rels) snap.set(rel, existsSync(join(root, rel)) ? readFileSync(join(root, rel)) : null);
  return snap;
}

// A directory on the way to `rel` that is a symbolic link: nothing is written under it.
function linkedParent(root, rel) {
  let cur = root;
  for (const part of rel.split("/").slice(0, -1)) {
    cur = join(cur, part);
    try {
      if (lstatSync(cur).isSymbolicLink()) return true;
    } catch {
      return false;
    }
  }
  return false;
}

// Put every file of the snapshot back byte for byte (and drop one the patch created). A link left
// where a file was is removed, never written through; a path under a linked directory is left alone.
// false when a file could not be put back: the journal then stays for the next run.
function putBack(root, snap) {
  let ok = true;
  for (const [rel, bytes] of snap) {
    const abs = join(root, rel);
    try {
      if (linkedParent(root, rel)) {
        ok = false;
        continue;
      }
      let st = null;
      try {
        st = lstatSync(abs);
      } catch {
        st = null;
      }
      if (bytes === null) {
        if (st) rmSync(abs, { force: true });
        continue;
      }
      if (st && st.isFile() && Buffer.compare(readFileSync(abs), bytes) === 0) continue;
      if (st && !st.isFile()) rmSync(abs, { force: true });
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, bytes);
    } catch {
      ok = false;
    }
  }
  return ok;
}

function readJournal(file) {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8"));
    return isObj(raw) && isObj(raw.files) ? raw : { files: {} };
  } catch {
    return { files: {} };
  }
}

// What a witness of this package killed without finishing (SIGKILL) left in its journal is put back
// first — only when the run that wrote it is gone; the journal of a live run is never touched.
function recoverJournal(root, pkg) {
  const file = journalFile(root, pkg);
  if (!existsSync(file)) return;
  const raw = readJournal(file);
  if (Number.isInteger(raw.pid) && raw.pid !== process.pid && pidAlive(raw.pid, raw.pidStart)) throw new Fail(2, `another run in package ${pkg} (pid ${raw.pid}): wait for it to finish; nothing was applied`);
  const snap = new Map();
  for (const [rel, b64] of Object.entries(raw.files)) if (witnessPathProblem(root, rel, [rel]) !== REFUSED_PATH) snap.set(rel, b64 === null ? null : Buffer.from(String(b64), "base64"));
  if (!putBack(root, snap)) throw new Fail(2, `earlier witness not undone in package ${pkg}: nothing was applied`);
  rmSync(file, { force: true });
}

// A witness patch changes contents only (AC-16): a link or a submodule it would make, or a file mode
// it would change, refuses it before anything is applied.
function patchModeProblem(text) {
  const modes = String(text).split("\n").map((line) => line.match(/^(new file mode|deleted file mode|old mode|new mode|index [0-9a-f]+\.\.[0-9a-f]+) (\d+)\s*$/)).filter(Boolean);
  // A link wins over any other mode line of the patch, whatever order git wrote them in.
  if (modes.some((m) => m[2] === "120000")) return REFUSED_LINK;
  for (const m of modes) {
    if (m[2] === "160000") return REFUSED_PATH;
    if (m[1] === "old mode" || m[1] === "new mode") return REFUSED_PATH;
    if (m[1] === "new file mode" && m[2] !== "100644") return REFUSED_PATH;
  }
  return null;
}

async function witnessCommand(root, pid, patchArg, deps) {
  const { state, doc } = activeRetire(root);
  if (oldFlowProblem(doc)) throw new Fail(1, OLD_FLOW);
  const { entries } = parsePlan(doc);
  const unit = planUnits(entries).find((u) => u.members.some((m) => m.id === pid));
  if (!unit) throw new Fail(1, `${pid} is not in the plan`);
  const member = unit.members.find((m) => m.id === pid);
  const subject = subjectOf(member.file);
  const listed = subjectFiles(root, subject, state.retireScope);
  const entry = listed ? entryFor(root, listed.tests) : null;
  if (!entry) throw new Fail(1, `subject outside the target: ${subject}`);
  const slug = state.slug;
  const patchFile = resolve(process.cwd(), patchArg);
  if (!existsSync(patchFile)) throw new Fail(1, "patch unreadable");
  const text = readFileSync(patchFile, "utf8");
  let out = "";
  const record = (verdict) => {
    editEvidence(root, slug, (ev) => {
      // Routed to the Opus before this verdict was judged (escalateWitness, `escalateNext`): this
      // verdict is the Sonnet's attempt and is owed too; the next one recorded settles.
      const ahead = isObj(ev.verdicts[pid]) && ev.verdicts[pid].escalateNext === true;
      ev.verdicts[pid] = { verdict, subject, ...(ahead ? { escalated: true } : {}) };
    });
    out += `${JSON.stringify({ verdict })}\n`;
  };
  if (text.trim() === "") {
    record(witnessVerdict({ proposed: false }));
    return { code: 0, stdout: out, stderr: "" };
  }
  const testFiles = listed.tests;
  const batchFiles = listed.source;
  const paths = patchPaths(text);
  if (!paths.length) throw new Fail(1, REFUSED_PATH);
  for (const p of paths) {
    const why = witnessPathProblem(root, p, batchFiles);
    if (why) throw new Fail(1, why);
  }
  const modeWhy = patchModeProblem(text);
  if (modeWhy) throw new Fail(1, modeWhy);
  const other = liveRuns(root, [entry])[0];
  if (other) throw new Fail(2, `another run in package ${entry.id} (pid ${other.pid}): wait for it to finish; nothing was applied`);
  try {
    markRun(root, entry.id);
  } catch {
    throw new Fail(2, `another run in package ${entry.id}: wait for it to finish; nothing was applied`);
  }
  const copies = [];
  let snap = null;
  let journal = null;
  // The source back byte for byte, the journal and the base copy gone (AC-16): on the way out, on a
  // signal, and in the slot's teardown when the slot ends the run first (preemption 75, memory 76, a
  // signal). The journal stays when a file could not be put back: the next run restores it. Once all
  // is back the mark is gone and another run may own the files: a later call does nothing.
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    const back = putBack(root, snap ?? new Map());
    if (journal && back) {
      rmSync(journal, { force: true });
      journal = null;
    }
    for (const rel of copies.splice(0)) rmSync(join(root, rel), { force: true });
    unmarkRun(root, entry.id);
    cleaned = back;
  };
  // A signal (R-7). While the slot is held its own handler ends the runner, calls the teardown above
  // and frees the entry before it exits: this one only notes the signal (SIGHUP, which the slot does
  // not handle, goes to it as SIGTERM). Waiting for the slot, the patch is put back here and the slot
  // exits; with no slot of its own (outside it, or reentrant under a parent's), this one cleans up and
  // exits. A witness that got a signal records no verdict.
  let phase = "outside";
  let signalled = null;
  const onSignal = (sig, code) => () => {
    signalled ??= code;
    if (phase === "running") {
      if (sig === "SIGHUP") process.kill(process.pid, "SIGTERM");
      return;
    }
    cleanup();
    if (phase === "queued") {
      if (sig === "SIGHUP") process.kill(process.pid, "SIGTERM");
      return;
    }
    exitAfterFlush(code);
  };
  const signals = [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]].map(([sig, code]) => [sig, onSignal(sig, code)]);
  for (const [sig, fn] of signals) process.on(sig, fn);
  let verdict;
  let runnerFailed = false;
  try {
    recoverJournal(root, entry.id);
    snap = snapshotOf(root, paths);
    writeJsonAtomic(journalFile(root, entry.id), { pid: process.pid, pidStart: pidStartOf(process.pid), files: Object.fromEntries([...snap].map(([rel, b]) => [rel, b === null ? null : b.toString("base64")])) });
    journal = journalFile(root, entry.id);
    const applied = deps.applyPatch(root, text).applied;
    let retiredFails = false;
    let restFails = false;
    if (applied) {
      const strip = (f) => relToDir(entry.dir, f);
      const copy = member.file.replace(/\.(spec|test)(\.[cm]?[jt]sx?)$/, ".retire-base.$1$2");
      const base = baseText(root, deps, baseRef(root, deps), member.file);
      const timeoutMs = WITNESS_LIMIT_MS;
      phase = "queued";
      const ran = await withHeavySlot("run", async (slot) => {
        phase = slot.reentrant ? "outside" : "running";
        if (signalled !== null) return { interrupted: true };
        if (base === null || copy === member.file) return { runnerFailed: true };
        writeFileSync(join(root, copy), base);
        copies.push(copy);
        const pattern = unit.kind === "harness" ? undefined : `^${escapeRe(member.title)}$`;
        // A run answers only by a clean exit or by a non-zero exit its failing tests explain. A runner
        // that cannot answer (no runner, the time limit, an error, a crash with no failing test
        // counted, a run it could not read) is not a verdict, in either run: the candidate goes back
        // (AC-18).
        const unanswered = (r) => !r || r.unavailable || r.timedOut || (r.status !== 0 && !(r.failed > 0));
        try {
          const first = await deps.runTests(root, entry, { tests: [strip(copy)], pattern, timeoutMs }, slot);
          if (unanswered(first)) return { runnerFailed: true };
          if (!(first.failed > 0)) {
            // The filtered run passed: the retired test may only fail after another test of its file
            // changed module state, so the whole base copy answers (same time limit, no name filter).
            if (pattern === undefined) return { retiredFails: false, restFails: false };
            const whole = await deps.runTests(root, entry, { tests: [strip(copy)], timeoutMs }, slot);
            if (unanswered(whole)) return { runnerFailed: true };
            if (!Array.isArray(whole.failedTitles) || !whole.failedTitles.includes(member.title)) return whole.status === 0 ? { retiredFails: false, restFails: false } : { runnerFailed: true };
          }
          const rest = await deps.runTests(root, entry, { tests: testFiles.map(strip), timeoutMs }, slot);
          if (unanswered(rest)) return { runnerFailed: true };
          return { retiredFails: true, restFails: rest.status !== 0 };
        } catch {
          return { runnerFailed: true };
        }
      }, { root, onTeardown: cleanup }).finally(() => {
        phase = "outside";
      });
      if (signalled !== null) {
        cleanup();
        await exitAfterFlush(signalled);
      }
      if (ran.runnerFailed) runnerFailed = true;
      else ({ retiredFails, restFails } = ran);
    }
    if (!runnerFailed) verdict = witnessVerdict({ proposed: true, applies: applied, retiredFails, restFails });
  } finally {
    cleanup();
    for (const [sig, fn] of signals) process.off(sig, fn);
  }
  const ctx = { ref: baseRef(root, deps), units: planUnits(entries), kept: new Set(readEvidence(root, slug).kept.map((k) => k.id)) };
  if (runnerFailed) {
    recordKept(root, slug, restoreUnits(root, deps, ctx, [{ unit, reason: "witness failed" }]));
    return { code: 0, stdout: `${JSON.stringify({ verdict: null, restored: "witness failed" })}\n`, stderr: "" };
  }
  record(verdict);
  if (verdict === "witness") {
    recordKept(root, slug, restoreUnits(root, deps, ctx, [{ unit, reason: "witness" }]));
  }
  return { code: 0, stdout: out, stderr: "" };
}

// ------------------------------------------------------------------ plan (the picker's file → P-n lines)

const oldFlowProblem = (doc) => (parseScope(doc).problems.includes(OLD_FLOW) ? OLD_FLOW : null);

const PRINT_LINE = /^fingerprint: (\S+)$/;

// One physical line of the picker's file: `{ action, group, file, title, harness, reason, cover }` or
// null when it is outside the format. `cover` is the text after ` · covered by ` (null when absent).
function readPickerLine(line) {
  if (!line.startsWith("- ")) return null;
  const body = line.slice(2);
  let action = null;
  let group = null;
  let file = "";
  let title = "";
  let harness = "";
  let rest = "";
  if (body.startsWith("harness ")) {
    const h = readCodeSpan(body, 8);
    if (!h || !body.startsWith(" · ", h.end)) return null;
    const f = readCodeSpan(body, h.end + 3);
    if (!f) return null;
    action = "harness";
    harness = h.text;
    file = f.text;
    rest = body.slice(f.end);
  } else {
    const cut = body.indexOf(" · ");
    if (cut === -1) return null;
    const actionText = body.slice(0, cut);
    const g = actionText.match(/^combine (G-[1-9]\d*)$/);
    if (actionText === "delete") action = "delete";
    else if (g) {
      action = "combine";
      group = g[1];
    } else return null;
    const ft = readFileTitle(body.slice(cut + 3));
    if (!ft || ft.title === "") return null;
    file = ft.file;
    title = ft.title;
    rest = ft.rest;
  }
  if (!rest.startsWith(" · ")) return null;
  const tail = rest.slice(3);
  const at = tail.indexOf(" · ");
  const reason = at === -1 ? tail : tail.slice(0, at);
  const after = at === -1 ? null : tail.slice(at + 3);
  if (reason === "") return null;
  let cover = null;
  if (after !== null) {
    if (!after.startsWith("covered by ")) return null;
    cover = after.slice("covered by ".length);
  }
  if (action !== "harness" && cover === null) return null;
  return { action, group, file, title, harness, reason, cover };
}

const unsafePath = (file) => file.startsWith("/") || file.includes("\\") || file.split("/").some((s) => s === ".." || s === ".");

// The lines of the picker's file judged one by one (checks 1 to 12 of AC-6), then together: a cover
// that is a candidate (AC-7) and a group short of two members or spread over two files. The result
// does not depend on the order of the lines (R-3): every joint check reads the set of survivors.
// `entry` is the subject's listing for the item's `target` (subjectFiles). A candidate's file (or a
// harness line's) outside the subject's place is `outside the subject`; one inside it that is no runnable
// test falls to the later checks (protected, test does not exist), so a survivor's file is a listed one.
// A cover must be a listed file — the only ones `prove` runs (AC-15) — else `cover in another subject`.
function judgePickerLines(root, entry, target, lines) {
  const inPlace = subjectPlace(entry.subject, target);
  const listed = new Set(entry.tests);
  const texts = new Map();
  const textOf = (file) => {
    if (!texts.has(file)) {
      let text = null;
      try {
        text = existsSync(join(root, file)) ? readFileSync(join(root, file), "utf8") : null;
      } catch {
        text = null;
      }
      texts.set(file, text);
    }
    return texts.get(file);
  };
  // A file that is not a test file (`parsePlan` reads the same TEST_FILE) holds no test: a candidate,
  // a cover or the test file of a harness line naming one is `test does not exist` / `cover does not
  // exist`, so `plan` never writes a line `parsePlan` would refuse.
  const holdsTests = (file) => TEST_FILE.test(file) && !unsafePath(file) && textOf(file) !== null;
  const statusOf = (file, title) => (holdsTests(file) ? completeTitle(textOf(file), file, title) : { status: "missing", title });
  const refused = [];
  const seen = new Map();
  const survivors = [];
  for (const { n, line } of lines) {
    const no = (reason) => refused.push({ line: n, reason });
    let p = readPickerLine(line);
    if (!p) {
      no("line out of format");
      continue;
    }
    if (!PLAN_REASONS.has(p.reason)) {
      no("reason not in the list");
      continue;
    }
    if (PLAN_REASONS.get(p.reason) !== p.action) {
      no("action does not match the reason");
      continue;
    }
    let covers = [];
    if (p.action === "delete") {
      covers = readCoverKeys(p.cover) ?? null;
      if (!covers) {
        no("cover does not match the action");
        continue;
      }
    } else if (p.action === "combine") {
      if (p.cover !== p.group) {
        no("cover does not match the action");
        continue;
      }
    } else if (p.cover !== null) {
      no("cover does not match the action");
      continue;
    }
    if (!inPlace(p.file)) {
      no("outside the subject");
      continue;
    }
    let shielded = null;
    if (unsafePath(p.file)) shielded = "invalid path";
    else {
      const text = textOf(p.file);
      try {
        shielded = retireProtection({ file: p.file, readsSourceAsText: text !== null && readsSourceAsText(text), callsSpecRows: text !== null && /\bspecRows\s*\(/.test(maskCode(text)) }, root);
      } catch (e) {
        shielded = e.message;
      }
    }
    if (shielded) {
      no(`protected: ${shielded}`);
      continue;
    }
    const own = p.action === "harness" ? { status: holdsTests(p.file) ? "found" : "missing", title: p.title } : statusOf(p.file, p.title);
    if (own.status === "missing") {
      no("test does not exist");
      continue;
    }
    const coverReads = covers.map((k) => {
      const [f, t] = splitKey(k);
      return { f, t, ...statusOf(f, t) };
    });
    if (own.status === "repeated" || coverReads.some((c) => c.status === "repeated")) {
      no("title repeated in the file");
      continue;
    }
    if (own.status === "ambiguous" || coverReads.some((c) => c.status === "ambiguous")) {
      no("ambiguous title");
      continue;
    }
    const wasCompleted = own.status === "completed" || coverReads.some((c) => c.status === "completed");
    if (p.action !== "harness") p = { ...p, title: own.title };
    covers = coverReads.map((c) => `${c.f}${SEP}${c.title}`);
    if (p.action === "harness" && (TEST_FILE.test(p.harness) || !SUPPORT_FILE.test(p.harness) || !harnessPlace(root, p.file, p.harness))) {
      no("harness is not a support file");
      continue;
    }
    const key = p.action === "harness" ? null : `${p.file}${SEP}${p.title}`;
    if (key !== null) {
      if (seen.has(key)) {
        no(`same test as line ${seen.get(key)}`);
        continue;
      }
    }
    const missing = coverReads.find((c) => c.status === "missing");
    if (missing) {
      no("cover does not exist");
      continue;
    }
    if (covers.some((k) => !listed.has(splitKey(k)[0]))) {
      no("cover in another subject");
      continue;
    }
    if (key !== null) seen.set(key, n);
    survivors.push({ n, p, key, covers, wasCompleted });
  }
  // AC-7: a test that is a candidate and also a cover of a line of the same file drops both lines.
  const candidateKeys = new Set(survivors.map((s) => s.key).filter((k) => k !== null));
  const coverKeys = new Set(survivors.flatMap((s) => s.covers));
  const alone = [];
  for (const s of survivors) {
    if (s.covers.some((k) => candidateKeys.has(k)) || (s.key !== null && coverKeys.has(s.key))) refused.push({ line: s.n, reason: "cover is a candidate" });
    else alone.push(s);
  }
  const groups = new Map();
  for (const s of alone) if (s.p.action === "combine") groups.set(s.p.group, [...(groups.get(s.p.group) ?? []), s]);
  const dropped = new Set();
  for (const [g, list] of groups) {
    let why = null;
    if (list.length < 2) why = `${g}: combine needs at least two tests`;
    else if (new Set(list.map((s) => s.p.file)).size > 1) why = `${g}: combine across different files`;
    if (!why) continue;
    for (const s of list) {
      refused.push({ line: s.n, reason: why });
      dropped.add(s.n);
    }
  }
  return { accepted: alone.filter((s) => !dropped.has(s.n)), refused: refused.sort((a, b) => a.line - b.line) };
}

// `file › title` → [file, title] (the file of a key never holds the separator).
function splitKey(key) {
  const i = key.indexOf(SEP);
  return [key.slice(0, i), key.slice(i + SEP.length)];
}

// `retire.mjs plan <subject> <file>` (AC-5 to AC-8): checks 1 to 6 outside the lock, 7 and 8 and the
// writes of the doc and of the evidence inside it, so that parallel calls lose no line.
function planCommand(root, args) {
  const [subject, pickerPath, ...extra] = args;
  if (!subject || !pickerPath || extra.length) throw new Fail(2, USAGE);
  const { state, doc } = activeRetire(root);
  if (state.stage !== "specs") throw new Fail(1, "the plan only changes in specs");
  const old = oldFlowProblem(doc);
  if (old) throw new Fail(1, old);
  const entry = subjectFiles(root, subject, state.retireScope);
  if (!entry) throw new Fail(1, `subject outside the target: ${subject}`);
  let raw = "";
  try {
    raw = readFileSync(pickerPath, "utf8");
  } catch {
    throw new Fail(1, "picker file unreadable");
  }
  const physical = raw.replace(/^﻿/, "").split("\n").map((l, i) => ({ n: i + 1, line: l.replace(/\r$/, "").trimEnd() }));
  const first = physical.find((l) => l.line.trim() !== "");
  const printed = first?.line.match(PRINT_LINE);
  if (!printed) throw new Fail(1, "picker file without fingerprint");
  const candidates = physical.filter((l) => l.n > first.n && l.line.trim() !== "");
  const nominated = new Set(collectNominations(root, state.retireScope).candidates.map((c) => `${c.file}${SEP}${c.title}`));
  const evidenceFile = retireEvidencePath(root);
  mkdirSync(dirname(evidenceFile), { recursive: true });
  return withLockSync(`${evidenceFile}.lock`, () => {
    const now = activeRetire(root);
    const ev = readEvidence(root, now.state.slug);
    ev.subjects = isObj(ev.subjects) ? ev.subjects : {};
    if (Object.hasOwn(ev.subjects, subject)) throw new Fail(1, `subject already in the plan: ${subject}`);
    const fingerprint = subjectFingerprint(root, { tests: entry.tests, source: entry.source });
    if (printed[1] !== fingerprint) throw new Fail(1, `stale plan: ${subject}`);
    const { accepted, refused } = judgePickerLines(root, entry, state.retireScope, candidates);
    const body = sectionLines(now.doc, SPEC_HEADING) ?? [];
    let nextP = 1 + Math.max(0, ...body.map((l) => Number(l.match(/^- \*\*P-(\d+)\*\*/)?.[1] ?? 0)));
    let nextG = 1 + Math.max(0, ...body.flatMap((l) => [...l.matchAll(/\bG-(\d+)\b/g)].map((m) => Number(m[1]))));
    const groupRisk = new Map();
    const risks = accepted.map((s) => {
      const { p } = s;
      const r = p.action === "harness" ? candidateRisk({ root, file: p.file, harness: p.harness }).risk : candidateRisk({ root, file: p.file, title: p.title }).risk;
      if (p.action === "combine" && r) groupRisk.set(p.group, true);
      return r;
    });
    const groupIds = new Map();
    const added = [];
    const newLines = accepted.map((s, i) => {
      const { p, key, covers } = s;
      const id = `P-${nextP++}`;
      added.push(id);
      let gid = null;
      if (p.action === "combine") {
        if (!groupIds.has(p.group)) groupIds.set(p.group, `G-${nextG++}`);
        gid = groupIds.get(p.group);
      }
      const risk = p.action === "combine" ? groupRisk.get(p.group) === true : risks[i];
      const tail = `${nominated.has(key ?? "") ? "nominated" : "found"} · risk: ${risk ? "yes" : "no"}`;
      if (p.action === "harness") return `- **${id}** — harness ${encodeCodeSpan(p.harness)} · ${encodeCodeSpan(p.file)} · ${p.reason} · ${tail}`;
      const at = `${encodeCodeSpan(p.file)} › ${encodeCodeSpan(p.title)}`;
      const cover = p.action === "combine" ? gid : covers.map((k) => { const [f, t] = splitKey(k); return `${encodeCodeSpan(f)} › ${encodeCodeSpan(t)}`; }).join(", ");
      return `- **${id}** — ${p.action === "combine" ? `combine ${gid}` : "delete"} · ${at} · ${p.reason} · covered by ${cover} · ${tail}`;
    });
    if (newLines.length) {
      const lines = now.doc.split("\n");
      const head = lines.findIndex((l) => new RegExp(`^##\\s+${escapeRe(SPEC_HEADING)}\\s*$`).test(l.replace(/\r$/, "")));
      if (head === -1) throw new Fail(1, `doc without ## ${SPEC_HEADING}`);
      let end = lines.findIndex((l, i) => i > head && /^##\s/.test(l));
      if (end === -1) end = lines.length;
      let last = head;
      for (let i = head + 1; i < end; i++) if (lines[i].trim() !== "") last = i;
      const insert = last === head ? ["", ...newLines] : newLines;
      if (end === last + 1 && end < lines.length) insert.push("");
      lines.splice(last + 1, 0, ...insert);
      const docFile = join(root, now.docRel);
      const tmp = `${docFile}.${process.pid}.tmp`;
      writeFileSync(tmp, lines.join("\n"));
      renameSync(tmp, docFile);
    }
    ev.subjects[subject] = { fingerprint, accepted: added.length, refused: refused.length };
    writeJsonAtomic(evidenceFile, ev);
    return { code: 0, stdout: `${JSON.stringify({ subject, added, refused, completed: accepted.filter((s) => s.wasCompleted).map((s) => s.n).sort((a, b) => a - b) }, null, 2)}\n`, stderr: "" };
  });
}

// ------------------------------------------------------------------ prove (AC-15, AC-16)

const COVERAGE_LIMIT_MS = 20 * 60000;

// `<file>:<a>-<b>` ranges (package-relative file) of a set of `<repo file>:<line>` pairs.
function lineRanges(pkgDir, pairs) {
  const byFile = new Map();
  for (const pair of pairs) {
    const at = pair.lastIndexOf(":");
    const file = pair.slice(0, at);
    byFile.set(file, [...(byFile.get(file) ?? []), Number(pair.slice(at + 1))]);
  }
  const out = [];
  for (const file of [...byFile.keys()].sort(byBytes)) {
    const lines = [...new Set(byFile.get(file))].sort((a, b) => a - b);
    let a = null;
    let b = null;
    for (const l of lines) {
      if (a !== null && l === b + 1) b = l;
      else {
        if (a !== null) out.push(`${relToDir(pkgDir, file)}:${a}-${b}`);
        a = l;
        b = l;
      }
    }
    if (a !== null) out.push(`${relToDir(pkgDir, file)}:${a}-${b}`);
  }
  return out;
}

// A Stryker report of the `.retire-base.` copies, with the copies' keys read as the real test files.
const unBaseReport = (report) => (isObj(report) && isObj(report.testFiles) ? { ...report, testFiles: Object.fromEntries(Object.entries(report.testFiles).map(([k, v]) => [k.replace(".retire-base.", "."), v])) } : report);

// `retire.mjs prove <subject>`: the proof of one subject, by coverage off the risk path and by the
// Stryker over the risk candidates' lines on it. Nothing is repeated after it fails (R-9).
async function proveCommand(root, args, deps) {
  const [subject, ...extra] = args;
  if (!subject || extra.length) throw new Fail(2, USAGE);
  const { state, doc } = activeRetire(root);
  const old = oldFlowProblem(doc);
  if (old) throw new Fail(1, old);
  if (state.stage !== "tests") throw new Fail(1, "prove only runs in tests");
  const planned = parsePlan(doc).all.filter((e) => subjectOf(e.file) === subject);
  if (!planned.length) throw new Fail(1, `subject without a line in the plan: ${subject}`);
  const listed = subjectFiles(root, subject, state.retireScope);
  if (!listed) throw new Fail(1, `subject outside the target: ${subject}`);
  const entry = entryFor(root, listed.tests);
  if (!entry) throw new Fail(1, `subject outside the target: ${subject}`);
  const slug = state.slug;
  const skipped = (why) => ({ code: 0, stdout: `${JSON.stringify({ subject, skipped: why })}\n`, stderr: "" });
  const recorded = readEvidence(root, slug);
  if (planned.every((e) => recorded.kept.some((k) => k.id === e.id))) return skipped("nothing to prove");
  if (recorded.subjects?.[subject]?.proof?.tree === proofTree(root, subject, planned, listed)) return skipped("already proved");
  const pkgDir = join(root, entry.dir);
  const strip = (f) => relToDir(entry.dir, f);
  const ref = baseRef(root, deps);
  const baseOf = (f) => baseText(root, deps, ref, f);
  const testFiles = listed.tests;
  const units = planUnits(planned);
  const applied = (u) => {
    if (u.kind === "harness") {
      const m = u.members[0];
      if (!harnessSafe(root, m.harness)) return false;
      const was = baseOf(m.harness);
      const file = baseOf(u.file);
      return currentText(root, m.harness) !== (was ?? "") || (file !== null && currentText(root, u.file) !== file);
    }
    return unitOut(baseOf(u.file) ?? "", currentText(root, u.file), u).length > 0;
  };
  const active = units.filter(applied);
  const isRiskUnit = (u) => u.members.some((m) => m.risk === "yes");

  const decisions = new Map();
  const decide = (u, reason) => {
    if (!decisions.has(u.id)) decisions.set(u.id, reason);
  };
  const decideAll = (list, reason) => {
    for (const u of list) decide(u, reason);
  };
  const copies = new Map();
  const dropCopies = () => {
    for (const rel of copies.values()) rmSync(join(root, rel), { force: true });
    copies.clear();
  };
  const copyOf = (file) => {
    if (copies.has(file)) return copies.get(file);
    const text = baseOf(file);
    const rel = file.replace(/\.(spec|test)(\.[cm]?[jt]sx?)$/, ".retire-base.$1$2");
    if (text === null || rel === file) return null;
    writeFileSync(join(root, rel), text);
    copies.set(file, rel);
    return rel;
  };
  const srcOnly = (lines) => Object.fromEntries(Object.entries(lines ?? {}).filter(([f]) => inDir(entry.dir, f) && isSource(root, f)));
  const pairsOf = (lines) => Object.entries(srcOnly(lines)).flatMap(([f, ls]) => ls.map((l) => `${f}:${l}`));
  let strykerRuns = 0;
  let pretestProblem = null;

  if (active.length) {
    // A live mark refuses this run whoever wrote it: a run of this very process included.
    let mark = null;
    try {
      mark = JSON.parse(readFileSync(join(pkgDir, ".stryker-tmp", "gate-run.json"), "utf8"));
    } catch {
      mark = null;
    }
    if (mark && Number.isInteger(mark.pid) && pidAlive(mark.pid, mark.pidStart)) throw new Fail(2, `another run in package ${entry.id} (pid ${mark.pid}): wait for it to finish; nothing was measured or recorded`);
    claimPackage(root, entry, (other) => `another run in package ${entry.id} (pid ${other.pid}): wait for it to finish; nothing was measured or recorded`);
    const onTeardown = () => {
      dropCopies();
      unmarkRun(root, entry.id);
    };
    try {
      await withHeavySlot("run", async (slot) => {
        pretestProblem = await pretest(slot, root, entry);
        if (pretestProblem) return;
        const cov = (tests, o = {}) => deps.runCoverage(root, entry, tests.map(strip), slot, { ...o, timeoutMs: COVERAGE_LIMIT_MS });
        // The lines a unit's base tests cover: one run per member (by its title), or the file's whole
        // base copy for a harness. A run is never made twice.
        const owned = new Map();
        const unitLines = async (u) => {
          if (owned.has(u.id)) return owned.get(u.id);
          const copy = copyOf(u.file);
          const lines = new Set();
          let result = { lines };
          if (!copy) result = { error: "no base copy" };
          else {
            for (const pattern of u.kind === "harness" ? [undefined] : u.members.map((m) => `^${escapeRe(m.title)}$`)) {
              const r = await cov([copy], pattern ? { pattern } : {});
              if (r.error || r.unavailable) {
                result = { error: r.error ?? "coverage unavailable" };
                break;
              }
              for (const p of pairsOf(r.lines)) lines.add(p);
            }
          }
          owned.set(u.id, result);
          return result;
        };

        // 1. the lines the risk candidates cover (base)
        const risk = active.filter(isRiskUnit);
        const ranges = new Set();
        if (risk.length) {
          for (const u of risk) {
            const r = await unitLines(u);
            if (r.error) {
              decideAll(risk, "measurement failed");
              break;
            }
            if (!r.lines.size) decide(u, "measurement failed");
          }
        }

        // 2. the coverage route: the candidates with no risk
        const plain = active.filter((u) => !isRiskUnit(u));
        const lateCoverage = new Map();
        const decideCov = (u, reason) => {
          if (isRiskUnit(u)) {
            if (!lateCoverage.has(u)) lateCoverage.set(u, reason);
          } else decide(u, reason);
        };
        const decideAllCov = (list, reason) => {
          for (const u of list) decideCov(u, reason);
        };
        if (active.length) {
          const bases = testFiles.map(copyOf).filter(Boolean);
          const b = await cov(bases);
          if (b.error || b.unavailable) decideAllCov(active, "measurement failed");
          else {
            const a = await cov(testFiles);
            if (a.error || a.unavailable) decideAllCov(active, "verification failed");
            else {
              const loss = coverageLoss(srcOnly(b.lines), srcOnly(a.lines));
              const owners = new Map();
              let failed = false;
              if (loss.length) {
                for (const u of active) {
                  const r = await unitLines(u);
                  if (r.error) {
                    if (!isRiskUnit(u)) failed = true;
                    continue;
                  }
                  for (const l of loss) if (r.lines.has(l)) owners.set(l, new Set([...(owners.get(l) ?? []), u.id]));
                }
              }
              if (failed) decideAll(plain, "measurement failed");
              else {
                for (const lost of loss) {
                  const own = owners.get(lost) ?? new Set();
                  if (!own.size) decideAllCov(active, `unowned loss: ${lost}`);
                  else if (![...own].some((id) => decisions.has(id) || lateCoverage.has(active.find((u) => u.id === id)))) for (const u of active) if (own.has(u.id)) decideCov(u, `lost coverage: ${lost}`);
                }
              }
            }
          }
        }

        // 3. the Stryker route: the risk candidates still standing
        const strykerStep = async () => {
        const live = risk.filter((u) => !decisions.has(u.id));
        if (!live.length) return;
        for (const u of live) for (const p of owned.get(u.id).lines) ranges.add(p);
        const mutate = lineRanges(entry.dir, ranges);
        const treeSet = strykerTestSet(root, testFiles).tests;
        const baseSet = strykerTestSet(root, testFiles.map(copyOf).filter(Boolean)).tests;
        if (!treeSet.length || !baseSet.length) return decideAll(live, "verification failed");
        const two = active.some((u) => !decisions.has(u.id) && u.kind !== "single");
        const outKeys = new Set(active.filter((u) => !decisions.has(u.id)).flatMap((u) => (u.kind === "harness" ? [] : u.members.map(entryKey))));
        const safe = subject.replace(/[^A-Za-z0-9._-]/g, "_");
        const run = async (tests, name, timeoutMs) => {
          const line = openSpent(root, entry.dir, slug, subject, "prove");
          line.start();
          let out;
          let minutes = 0;
          try {
            strykerRuns += 1;
            out = await deps.runMutation(root, entry, { tests: tests.map(strip), mutate, reportRel: `${DEDUPE_DIR}/${slug}/prove-${safe}-${name}.json`, ...(timeoutMs ? { timeoutMs } : {}) }, slot);
          } finally {
            minutes = line.close();
          }
          return { out, minutes };
        };
        const measure = (out, rename) => {
          try {
            return readMeasure(repoReport(rename(out.report), root, pkgDir));
          } catch {
            return null;
          }
        };
        if (spentMinutes(root, slug) >= BUDGET_MINUTES) return decideAll(live, "budget exhausted");
        const first = await run(baseSet, "base");
        if (first.out.error) return decideAll(live, "measurement failed");
        const before = measure(first.out, unBaseReport);
        if (!before) return decideAll(live, "measurement failed");
        let after = null;
        if (two) {
          if (spentMinutes(root, slug) >= BUDGET_MINUTES) return decideAll(live, "budget exhausted");
          const second = await run(treeSet, "tree", Math.max(10, 2 * first.minutes) * 60000);
          if (second.out.error) return decideAll(live, "verification failed");
          after = measure(second.out, (r) => r);
          if (!after) return decideAll(live, "verification failed");
        }
        for (const u of live) {
          const own = (key) => (u.kind === "harness" ? key.startsWith(`${u.file}${SEP}`) : u.members.some((m) => entryKey(m) === key));
          const mine = new Set();
          for (const [key, set] of before.kills) if (own(key)) for (const id of set) mine.add(id);
          const strict = !after || u.kind === "single" ? null : new Set([...after.tests].filter((t) => (u.kind === "harness" ? t.startsWith(`${u.file}${SEP}`) : !before.tests.has(t) || u.members.some((m) => entryKey(m) === t))));
          for (const ident of [...mine].sort((x, y) => byBytes(before.mutants.get(x).id, before.mutants.get(y).id))) {
            const info = before.mutants.get(ident);
            const was = before.killers.get(ident);
            const now = after ? (after.killers.get(ident) ?? new Set()) : new Set([...was].filter((t) => !outKeys.has(t)));
            if (!now.size || (strict && ![...now].some((t) => strict.has(t)))) {
              decide(u, `mutant no longer killed: ${info.id}`);
              break;
            }
            const need = Math.min(2, was.size);
            if (now.size < need) {
              decide(u, `risk floor: ${info.id} (${now.size} of ${need})`);
              break;
            }
          }
        }
        };
        await strykerStep();
        // The coverage a risk candidate would lose is held until the Stryker measured its lines.
        for (const [u, reason] of lateCoverage) decide(u, reason);
      }, { root, onTeardown });
    } finally {
      dropCopies();
      unmarkRun(root, entry.id);
    }
    if (pretestProblem) throw new Fail(2, pretestProblem);
  }

  const ctx = { ref, units, kept: new Set(readEvidence(root, slug).kept.map((k) => k.id)) };
  const restored = [];
  for (const u of active) {
    if (!decisions.has(u.id)) continue;
    const reason = decisions.get(u.id);
    recordKept(root, slug, restoreUnits(root, deps, ctx, [{ unit: u, reason }]));
    restored.push({ id: u.id, reason });
  }
  // R-5, on what is written: a touched file keeps a test and every criterion id it named. Each pass
  // puts back, on the file as it stands now, the units that lost the id (or one when the file is empty).
  for (let again = true, n = 0; again && n < 5; n++) {
    again = false;
    const remaining = active.filter((u) => !decisions.has(u.id));
    for (const file of new Set(remaining.map((u) => u.file))) {
      const base = baseOf(file) ?? "";
      const cur = currentText(root, file);
      const inFile = remaining.filter((u) => u.file === file && !decisions.has(u.id));
      if (!inFile.length) continue;
      const have = namedIds(cur, file);
      const lostIds = [...namedIds(base, file)].filter((id) => !have.has(id)).sort(byBytes);
      let reason = null;
      let owners = inFile;
      if (lostIds.length) {
        reason = `criterion id would no longer be named: ${lostIds[0]}`;
        const own = inFile.filter((u) => u.members.some((m) => testIds(m.title ?? "").some((id) => lostIds.includes(id))));
        if (own.length) owners = own;
      } else if (testCount(base, file) > 0 && testCount(cur, file) === 0) {
        reason = "empty test file";
        owners = [inFile[0]];
      }
      if (!reason) continue;
      for (const u of owners) {
        decisions.set(u.id, reason);
        recordKept(root, slug, restoreUnits(root, deps, ctx, [{ unit: u, reason }]));
        restored.push({ id: u.id, reason });
      }
      again = true;
    }
  }
  const route = active.some(isRiskUnit) ? "stryker" : "coverage";
  // The tree as the restores left it: the listing is read again (a harness put back drops its import).
  const tree = proofTree(root, subject, planned, subjectFiles(root, subject, state.retireScope));
  editEvidence(root, slug, (ev) => {
    ev.subjects = isObj(ev.subjects) ? ev.subjects : {};
    ev.subjects[subject] = { ...(isObj(ev.subjects[subject]) ? ev.subjects[subject] : {}), route, proof: { tree, route, strykerRuns } };
  });
  return { code: 0, stdout: `${JSON.stringify({ subject, route, restored, strykerRuns }, null, 2)}\n`, stderr: "" };
}

// What the command line runs, as data: `{ code, stdout, stderr }`. `deps` is the injection point of
// the I/O (`retireDeps`); `subjects` and `collect` only read and call none of it. Every command but
// `check` refuses an item of the old flow (batches `L-n`).
export async function retireCommand(root, argv, deps = retireDeps) {
  try {
    const [cmd] = argv;
    if (cmd === "check") {
      const { state } = activeRetire(root);
      const problems = retireProblems(root, state, deps);
      return { code: problems.length ? 1 : 0, stdout: `${JSON.stringify({ problems }, null, 2)}\n`, stderr: "" };
    }
    if (cmd === "subjects" || cmd === "collect") {
      const { state, doc } = activeRetire(root);
      const old = oldFlowProblem(doc);
      if (old) throw new Fail(1, old);
      const out = cmd === "subjects" ? { subjects: listSubjects(root, state.retireScope) } : collectNominations(root, state.retireScope, deps);
      return { code: 0, stdout: `${JSON.stringify(out, null, 2)}\n`, stderr: "" };
    }
    if (cmd === "plan") return planCommand(root, argv.slice(1));
    if (cmd === "prove") return await proveCommand(root, argv.slice(1), deps);
    if (cmd === "restore") return await restoreCommand(root, argv.slice(1), deps);
    if (cmd === "witness") {
      if (!/^P-[1-9]\d*$/.test(argv[1] ?? "") || !argv[2]) throw new Fail(2, USAGE);
      return await witnessCommand(root, argv[1], argv[2], deps);
    }
    throw new Fail(2, USAGE);
  } catch (e) {
    return { code: e instanceof Fail ? e.code : 2, stdout: "", stderr: `retire: ${e.message}\n` };
  }
}

const USAGE = `usage: ${gcli("retire")} collect | subjects | plan <subject> <file> | prove <subject> | witness <P-n> <patch> | restore <P-n|G-n> --reason <reason> | check`;

async function main(argv, deps = retireDeps) {
  const r = await retireCommand(findRoot(process.cwd()), argv, deps);
  process.stdout.write(r.stdout);
  process.stderr.write(r.stderr);
  return r.code;
}

import { runAsMain } from './run-as-main.mjs';
const mainArgv1 = process.argv[1];
const mainUrl = import.meta.url;
if (runAsMain(mainArgv1, mainUrl)) {
  main(process.argv.slice(2)).then((code) => exitAfterFlush(code));
}
