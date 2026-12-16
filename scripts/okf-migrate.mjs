#!/usr/bin/env node
// OKF migration (features docs-open-knowledge-format and pipeline-writes-okf).
// Turns `docs/` into an Open Knowledge Format bundle and keeps it one:
// idempotent, re-runnable.
//
//   gated okf-migrate [--root <dir>] [--check] [--anonymize] [--stamp]
//
// For every converted file (every `.md` of the bundle outside a name or folder
// that starts with `.` and outside symbolic links) it
//   - writes the missing frontmatter fields (type by path, title, description,
//     tags, resource, timestamp) — an existing non-empty value is never
//     touched, except the timestamp under --stamp (below);
//   - rewrites relative links to root-absolute ones (a link that leaves the
//     bundle becomes plain text and fills `resource`);
//   - renames a legacy INDEX.md / README.md to index.md;
//   - generates an index.md in every folder without a curated one, keeps the
//     `okf:index` block of a curated index.md, and regenerates the root log.md
//     (items of features/, fixes/, hotfixes/ and retires/ only);
//   - with --anonymize, swaps phones, e-mails, CPFs and CNPJs for synthetic
//     values, except in the docs of the exception list (whose every entry
//     must carry `max`, an integer ≥ 1);
//   - with --stamp, writes `timestamp` = now in every doc that changed in the
//     item (since `git merge-base HEAD development`) whose timestamp is
//     missing, invalid or not after the base; the generated indexes and
//     log.md follow, as always, the timestamps of what they list.
// A file whose frontmatter it cannot read (or with a BOM, a `\r` or bytes
// that are not UTF-8) is left untouched and reported in `invalid`.
//
// stdout: one JSON line {changed, files, broken, outside, invalid, anonymized,
// anonymizeSkipped}. Exit 0 done, 1 when `invalid` is not empty (or, with
// --check, when something would change), 2 (stdout empty) for a bad root, a
// name collision, a bad exception list, --stamp without a base, a bad flag or
// an internal error. Importing this module runs nothing: the CLI only runs as
// `process.argv[1]`.

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  K_CODE,
  K_FENCE,
  K_TEXT,
  allowMaxValid,
  assertRoot,
  baseChanges,
  baseOf,
  errorLine,
  byteCompare,
  comparableText,
  decodePath,
  decodeUtf8,
  defaultRoot,
  docVerifiers,
  earliestLine,
  encodePath,
  findLinks,
  findPii,
  folderOf,
  foldersNeedingIndex,
  hrefKind,
  inside,
  isCalendarDate,
  isConvertedPath,
  isGeneratedIndex,
  isoSeconds,
  parseFrontmatter,
  piiMatches,
  readAllowList,
  scanMarkdown,
  splitHref,
  timestampInstant,
  walkBundle,
  ALLOW_FILE,
  GEN_MARK,
} from "./okf-check.mjs";
import { L as tr, reEsc } from "./locale.mjs";
import { treeBase } from "./config.mjs";
import { findProjectRoot } from "./plugin-root.mjs";

const LABEL = "okf-migrate";
const BLOCK_START = "<!-- okf:index:start -->";
const BLOCK_END = "<!-- okf:index:end -->";
const LOG_TITLE = tr("okf.logTitle");
const LOG_DESCRIPTION = tr("okf.logDescription");
const indexTitle = (where) => `${tr("okf.indexOf")} ${where}`;
const indexDescription = (where) => tr("okf.indexDescription").replace("{where}", where);
const LOG_MAX = 200;
const DESCRIPTION_MAX = 200;
const ITEM_TYPES = { features: "Feature", fixes: "Fix", hotfixes: "Hotfix", retires: "Retire" };
// The type of the other first-level folders (AC-1 of pipeline-writes-okf);
// reports/ is Report or, for a `prompt-` file name, Prompt.
const FOLDER_TYPES = new Map([
  ["qa", "Prompt"],
  ["reunions", "Minutes"],
  ["templates", "Template"],
]);
const INDEX_NAME = /^(index|readme)\.md$/i;
const PACKAGES = /(?<![A-Za-z0-9_-])(server|socket|frontend|landing|e2e|shared|contracts|gateway-go)(?![A-Za-z0-9_-])/g;
const PACKAGES_LABEL = `${tr("okf.packagesLabel")}:`;
const DATE_BULLET = /^- \*\*Date:\*\* (\d{4})-(\d{2})-(\d{2})(?!\d)/;
const OBJECTIVE = new RegExp(`^ {0,3}(?:[-*+][ \\t]+)?\\*\\*${reEsc(tr("label.goal"))}[^*\\n]*:\\*\\*`);
const HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const SETEXT = /^ {0,3}(?:=+|-+)[ \t]*$/;
const THEMATIC = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
// A line that cannot open a prose paragraph (list, quote, table, HTML, rule).
const NOT_PROSE = /^(?: {0,3}(?:>|\||<)|[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$))/;
// A line that ends a paragraph.
const PARA_BREAK = /^(?: {0,3}(?:#{1,6}(?:[ \t]|$)|`{3,}|~{3,}|>|\|)|[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$))/;
const FIELD_ORDER = ["type", "title", "description", "tags", "resource", "timestamp"];

// ------------------------------------------------------------------ small helpers

const blank = (v) => v === undefined || (typeof v === "string" && v.trim() === "");
const filled = (v) => (typeof v === "string" && v.trim() !== "" ? v : null);
const stem = (rel) => baseOf(rel).replace(/\.md$/, "");
const depth = (dir) => (dir === "" ? 0 : dir.split("/").length);
// First segment of a path ("" for a file at the root).
const topOf = (rel) => (rel.includes("/") ? rel.slice(0, rel.indexOf("/")) : "");

// The path type of a converted file (AC-1 of both items). Every index.md is
// an Index and only the root log.md is the log; a log.md in a folder follows
// the folder.
function typeFor(rel) {
  if (baseOf(rel) === "index.md") return "Index";
  if (rel === "log.md") return "Guide";
  const top = topOf(rel);
  if (top === "") return "Analysis";
  if (ITEM_TYPES[top]) return ITEM_TYPES[top];
  if (rel.startsWith("knowledge/modules/")) return "Module";
  if (rel.startsWith("knowledge/contracts/")) return "Contract";
  if (/^knowledge\/conventions[^/]*\.md$/.test(rel)) return "Convention";
  if (top === "reports") return baseOf(rel).startsWith("prompt-") ? "Prompt" : "Report";
  return FOLDER_TYPES.get(top) ?? "Guide";
}

// Text of a markdown line in an index or log entry: `\`, `[`, `]`, backticks
// and `<` escaped so the line stays one link, newlines turned into spaces.
const entryText = (s) => String(s).replace(/\r\n|\r|\n/g, " ").replace(/[\\[\]`<]/g, (c) => `\\${c}`);

const quoted = (v) => JSON.stringify(v);

function fieldLine(key, value) {
  if (key === "type" || key === "timestamp") return `${key}: ${value}`;
  if (key === "tags") return `tags: [${value.map(quoted).join(", ")}]`;
  return `${key}: ${quoted(value)}`;
}

// ------------------------------------------------------------------ markdown reading

// Lines of `body` with the kind of their first character and the text that is
// not inside an HTML comment or a fence.
function mdLines(body) {
  const { kind, starts } = scanMarkdown(body);
  const out = [];
  for (let li = 0; li < starts.length; li++) {
    const s = starts[li];
    const e = li + 1 < starts.length ? starts[li + 1] - 1 : body.length;
    out.push({ s, e, line: body.slice(s, e), k: s < body.length ? kind[s] : K_TEXT });
  }
  const visible = (L) => {
    let v = "";
    for (let x = L.s; x < L.e; x++) if (kind[x] === K_TEXT || kind[x] === K_CODE) v += body[x];
    return v;
  };
  return { lines: out, visible };
}

// The first H1 (`# ` at column 0, outside fences and comments) without one
// `Feature:`/`Fix:`/`Hotfix:`/`Retire:` prefix; the file name when there is none (AC-2).
function deriveTitle(md, rel) {
  for (const L of md.lines) {
    if (L.k !== K_TEXT || !L.line.startsWith("# ")) continue;
    const t = L.line
      .slice(2)
      .trim()
      .replace(/^(?:Feature|Fix|Hotfix|Retire):/, "")
      .trim();
    return t || stem(rel);
  }
  return stem(rel);
}

function cleanProse(s) {
  return s
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replaceAll("**", "")
    .replaceAll("`", "")
    .replace(/\s+/g, " ")
    .trim();
}

function truncate(s) {
  const cps = Array.from(s);
  return cps.length > DESCRIPTION_MAX ? `${cps.slice(0, DESCRIPTION_MAX - 1).join("")}…` : s;
}

// The `**Goal…:**` text, else the first prose paragraph after the H1 (AC-3);
// null when there is neither.
function deriveDescription(md) {
  const { lines, visible } = md;
  for (let li = 0; li < lines.length; li++) {
    const L = lines[li];
    if (L.k !== K_TEXT) continue;
    const m = OBJECTIVE.exec(L.line);
    if (!m) continue;
    const parts = [visible({ s: L.s + m[0].length, e: L.e })];
    for (let k = li + 1; k < lines.length; k++) {
      const N = lines[k];
      if (N.k === K_FENCE || visible(N).trim() === "" || PARA_BREAK.test(N.line)) break;
      parts.push(visible(N));
    }
    const d = cleanProse(parts.join(" "));
    if (d) return truncate(d);
  }
  let li = lines.findIndex((L) => L.k === K_TEXT && L.line.startsWith("# ")) + 1;
  while (li < lines.length) {
    const L = lines[li];
    if (L.k === K_FENCE || visible(L).trim() === "" || HEADING.test(L.line)) {
      li++;
      continue;
    }
    if (NOT_PROSE.test(L.line) || THEMATIC.test(L.line)) {
      while (li < lines.length && lines[li].k !== K_FENCE && visible(lines[li]).trim() !== "") li++;
      continue;
    }
    const para = [visible(L)];
    let k = li + 1;
    for (; k < lines.length; k++) {
      const N = lines[k];
      if (N.k === K_FENCE || visible(N).trim() === "" || PARA_BREAK.test(N.line)) break;
      para.push(visible(N));
    }
    li = k;
    if (para.length > 1 && SETEXT.test(para[1])) continue;
    const d = cleanProse(para.join(" ").replace(/^\s*\*\*[^*]+?:\*\*/, ""));
    if (d) return truncate(d);
  }
  return null;
}

// Package names of the first `Affected packages:` line of an item doc, or the
// folders of a knowledge card (AC-4).
function deriveTags(md, rel) {
  const top = topOf(rel);
  if (ITEM_TYPES[top]) {
    for (const L of md.lines) {
      if (L.k === K_FENCE) continue;
      const at = L.line.indexOf(PACKAGES_LABEL);
      if (at < 0 || /<[^<>]*>/.test(L.line)) continue;
      const dot = L.line.indexOf("·");
      const seg = dot >= 0 && dot < at ? "" : L.line.slice(at + PACKAGES_LABEL.length, dot >= 0 ? dot : undefined);
      const out = [];
      for (const m of seg.matchAll(PACKAGES)) if (!out.includes(m[1])) out.push(m[1]);
      return out;
    }
    return [];
  }
  if (top === "knowledge") return rel.split("/").slice(1, -1);
  return [];
}

// The first `- **Date:** AAAA-MM-DD` bullet outside fences with a real date.
function dateBullet(md) {
  for (const L of md.lines) {
    if (L.k === K_FENCE) continue;
    const m = DATE_BULLET.exec(L.line);
    if (m && isCalendarDate(Number(m[1]), Number(m[2]), Number(m[3]))) return `${m[1]}-${m[2]}-${m[3]}`;
  }
  return null;
}

// Number of lines before the body of a parsed file.
function bodyOffset(raw, parsed) {
  return parsed.data ? raw.split("\n").indexOf("---", 1) + 1 : 0;
}

// The `okf:index` markers of a curated body: { start, end } line indexes,
// or { error: "line <n>" } when malformed.
function blockMarkers(body, offset) {
  const { kind, starts } = scanMarkdown(body);
  const lines = body.split("\n");
  let start = -1;
  let end = -1;
  for (let i = 0; i < lines.length; i++) {
    const k = starts[i] < body.length ? kind[starts[i]] : K_TEXT;
    if (k === K_FENCE || k === K_CODE) continue;
    const l = lines[i].trimEnd();
    if (l === BLOCK_START) {
      if (start >= 0) return { error: `line ${offset + i + 1}` };
      start = i;
    } else if (l === BLOCK_END) {
      if (start < 0 || end >= 0) return { error: `line ${offset + i + 1}` };
      end = i;
    }
  }
  if (start >= 0 && end < 0) return { error: `line ${offset + start + 1}` };
  return { start, end };
}

// The curated part of an index body: the block removed, the text before it
// ending in one newline.
function curatedPart(body, markers) {
  if (markers.start < 0) return body;
  const lines = body.split("\n");
  const pre = lines.slice(0, markers.start);
  while (pre.length && pre.at(-1).trim() === "") pre.pop();
  const head = pre.join("\n");
  const tail = lines.slice(markers.end + 1).join("\n");
  if (!head) return tail;
  return tail ? `${head}\n${tail}` : `${head}\n`;
}

// ------------------------------------------------------------------ links

// Renders `text[from, to)` with each link decided by `decide(link)`:
// null → kept; { dest } → new destination (inside `<…>` when the link had
// them, so a path with a space stays one destination); { plain } → plain text.
function renderLinks(text, links, from, to, decide) {
  let out = "";
  let pos = from;
  for (const L of links) {
    if (L.start < pos || L.end > to) continue;
    out += text.slice(pos, L.start);
    const inner = renderLinks(text, links, L.textStart, L.textEnd, decide);
    const d = decide(L);
    if (d && d.plain !== undefined) out += inner + d.plain;
    else {
      out += text.slice(L.start, L.textStart) + inner + text.slice(L.textEnd, L.destStart);
      if (!d) out += text.slice(L.destStart, L.destEnd);
      else out += L.bracketed ? `<${d.dest}>` : d.dest;
      out += text.slice(L.destEnd, L.end);
    }
    pos = L.end;
  }
  return out + text.slice(pos, to);
}

// ------------------------------------------------------------------ personal data

const pad4 = (n) => {
  if (n > 9999) throw new Error(`${LABEL}: more than 9999 distinct phones in one file`);
  return String(n).padStart(4, "0");
};

// The synthetic family each document kind is swapped into (AC-30): the CPF
// base 999999 + n (3 digits), the CNPJ root 99999999 + n (4 digits), plus
// right verifiers.
const DOC_FAMILY = {
  cpf: { head: "999999", width: 3, base: 9, word: "CPFs" },
  cnpj: { head: "99999999", width: 4, base: 12, word: "CNPJs" },
};

// AC-30: the n-th distinct CPF (CNPJ) of the text, by digits in order of first
// appearance, → its family with n, skipping n already held by a synthetic
// one of the family in the text. Only the digits change, in place.
function docEdits(src, docs) {
  const edits = [];
  for (const [kind, fam] of Object.entries(DOC_FAMILY)) {
    const own = docs.filter((d) => d.kind === kind);
    const taken = new Set(own.filter((d) => d.synthetic && d.digits.startsWith(fam.head)).map((d) => Number(d.digits.slice(fam.head.length, fam.base))));
    const numbers = new Map();
    let n = 0;
    for (const d of own) {
      if (d.synthetic) continue;
      if (!numbers.has(d.digits)) {
        do n++;
        while (taken.has(n));
        if (String(n).length > fam.width) throw new Error(`${LABEL}: more distinct ${fam.word} in one file than the synthetic family can hold`);
        const base = fam.head + String(n).padStart(fam.width, "0");
        numbers.set(d.digits, base + docVerifiers(kind, base));
      }
      const digits = numbers.get(d.digits);
      const chars = src.slice(d.start, d.end).split("");
      d.at.forEach((at, k) => (chars[at - d.start] = digits[k]));
      edits.push({ start: d.start, end: d.end, text: chars.join("") });
    }
  }
  return edits;
}

// AC-32: each phone → DDD 11 and subscriber 99999/9999 + n (one n per distinct
// DDD + last 8 digits, skipping n that already ends a synthetic phone of the
// text); each e-mail → contact@example.com; each CPF and CNPJ → docEdits.
// Only digits and addresses change.
function anonymizeText(src) {
  const ms = piiMatches(src);
  const emails = ms.filter((m) => m.kind === "email");
  const overlaps = (m, others) => others.some((e) => m.start < e.end && m.end > e.start);
  const phones = ms.filter((m) => m.kind === "phone" && !overlaps(m, emails));
  const docs = ms.filter((m) => (m.kind === "cpf" || m.kind === "cnpj") && !overlaps(m, emails) && !overlaps(m, phones));
  const taken = new Set(phones.filter((p) => p.synthetic).map((p) => p.digits.slice(-4)));
  const numbers = new Map();
  let n = 0;
  const edits = [];
  for (const p of phones) {
    if (p.synthetic) continue;
    const key = p.digits.slice(0, 2) + p.digits.slice(-8);
    if (!numbers.has(key)) {
      do n++;
      while (taken.has(pad4(n)));
      numbers.set(key, n);
    }
    const sub = (p.sub.length === 9 ? "99999" : "9999") + pad4(numbers.get(key));
    const chars = src.slice(p.start, p.end).split("");
    p.ddd.forEach((at) => (chars[at - p.start] = "1"));
    p.sub.forEach((at, k) => (chars[at - p.start] = sub[k]));
    edits.push({ start: p.start, end: p.end, text: chars.join("") });
  }
  for (const e of emails) edits.push({ start: e.start, end: e.end, text: tr("okf.syntheticEmail") });
  edits.push(...docEdits(src, docs));
  edits.sort((a, b) => b.start - a.start);
  let out = src;
  for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

// ------------------------------------------------------------------ git

function probeGit(abs) {
  const r = spawnSync("git", ["rev-parse", "--show-toplevel", "--show-prefix"], { cwd: abs, encoding: "utf8" });
  if (r.error || r.status !== 0) return null;
  const [top, prefix = ""] = r.stdout.split("\n");
  return top ? { top, prefix } : null;
}

// Bundle path → the latest committer date (ms) of a commit that touched it.
// One `git log` per run; only `%cI` is read, never author or e-mail.
function commitDates(abs, git) {
  const out = new Map();
  if (!git) return out;
  const r = spawnSync(
    "git",
    ["-c", "log.showSignature=false", "-c", "diff.relative=false", "log", "-z", "--no-renames", "--no-color", "--name-only", "--format=%x01%cI", "--", "."],
    { cwd: abs, encoding: "utf8", maxBuffer: 1 << 30 },
  );
  if (r.error || r.status !== 0) return out;
  for (const chunk of r.stdout.split("\x01").slice(1)) {
    const at = chunk.indexOf("\0");
    if (at < 0) continue;
    const ms = Date.parse(chunk.slice(0, at));
    if (!Number.isFinite(ms)) continue;
    for (const name of chunk.slice(at + 1).replace(/^\n/, "").split("\0")) {
      if (!name || !name.startsWith(git.prefix)) continue;
      const rel = name.slice(git.prefix.length);
      if (!(out.get(rel) >= ms)) out.set(rel, ms);
    }
  }
  return out;
}

// ------------------------------------------------------------------ writing

function atomicWrite(file, content, mode) {
  const tmp = join(dirname(file), `.okf-tmp-${process.pid}-${randomBytes(6).toString("hex")}`);
  try {
    writeFileSync(tmp, content, { flag: "wx" });
    if (mode !== undefined) chmodSync(tmp, mode);
    renameSync(tmp, file);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      // nothing left behind
    }
    throw e;
  }
}

// ------------------------------------------------------------------ migration

// The text with its frontmatter `timestamp` set to `iso` (the line replaced,
// with any list items under it, or added at the end of the block).
function withTimestamp(text, iso) {
  const lines = text.split("\n");
  const end = lines.indexOf("---", 1);
  if (lines[0] !== "---" || end < 0) return text;
  const at = lines.findIndex((l, i) => i > 0 && i < end && /^timestamp:(?: |$)/.test(l));
  if (at < 0) {
    lines.splice(end, 0, `timestamp: ${iso}`);
    return lines.join("\n");
  }
  let n = 1;
  while (at + n < end && /^ {2}-(?: |$)/.test(lines[at + n])) n++;
  lines.splice(at, n, `timestamp: ${iso}`);
  return lines.join("\n");
}

// Migrates the bundle at `root` (see the header). `stamp`: stamp the docs
// that changed in the item since `git merge-base HEAD <base>` (AC-8). Throws
// for a missing root, a root that is a file or a symbolic link, --stamp
// without a base, a name collision and a bad exception list — before writing
// anything.
export function migrateBundle({ root, check = false, anonymize = false, stamp = false, base, now = new Date() } = {}) {
  if (typeof root !== "string" || root === "") throw new Error(`${LABEL}: root not given`);
  // Default base: the one of the item that owns the bundle (a /hotfix may have recorded `main`).
  if (base === undefined) base = treeBase(findProjectRoot(resolve(root)));
  const abs = resolve(root);
  assertRoot(abs, LABEL);
  const nowMs = (now instanceof Date ? now : new Date(now)).getTime();
  if (!Number.isFinite(nowMs)) throw new Error(`${LABEL}: invalid now instant`);
  const nowIso = isoSeconds(nowMs);

  // The base of the item (AC-8, AC-9): what changed since it and its instant.
  let item = null;
  if (stamp) {
    item = baseChanges(abs, base);
    if (item.error) throw new Error(`${LABEL}: --stamp without a base: ${item.error}`);
  }

  const { files, dirs } = walkBundle(abs);
  const fileSet = new Set(files);
  const dirSet = new Set(dirs);
  const byDir = new Map();
  for (const rel of files) {
    const d = folderOf(rel);
    if (!byDir.has(d)) byDir.set(d, []);
    byDir.get(d).push(rel);
  }

  // Legacy index names → index.md, in every folder (every `.md` is converted);
  // more than one candidate in a folder stops the run before any write (AC-9).
  const renames = new Map();
  const collisions = [];
  for (const dir of dirs) {
    const names = (byDir.get(dir) ?? []).filter((rel) => INDEX_NAME.test(baseOf(rel)));
    if (names.length > 1) collisions.push(...names);
    else if (names.length === 1 && baseOf(names[0]) !== "index.md") renames.set(names[0], dir ? `${dir}/index.md` : "index.md");
  }
  if (collisions.length) {
    throw new Error(`${LABEL}: more than one index.md candidate in the same folder (rename or merge them by hand): ${collisions.join(", ")}`);
  }

  // A listed doc is never rewritten, whatever its count (the excess is the
  // validator's); an entry without an integer `max` ≥ 1 makes the list
  // unreadable (AC-28). A stale count is not a format error.
  let allowed = new Set();
  if (anonymize) {
    const allow = readAllowList(abs, LABEL);
    if (allow.entries === null || !allow.entries.every(allowMaxValid)) {
      throw new Error(`${LABEL}: ${ALLOW_FILE} is not a JSON array of { file, reason, max } (max an integer ≥ 1)`);
    }
    allowed = new Set(allow.entries.map((e) => e.file));
  }

  const records = [];
  for (const oldRel of files) {
    const rel = renames.get(oldRel) ?? oldRel;
    if (isConvertedPath(rel)) records.push({ oldRel, rel, dir: folderOf(rel), base: baseOf(rel) });
  }
  const needs = foldersNeedingIndex(records.map((r) => r.rel));
  // The root log.md is generated for every bundle that is not empty (AC-12,
  // AC-13 j), and it is a converted file: the root then needs its index.
  if (files.length) needs.add("");
  const filesAfter = new Set(fileSet);
  for (const [o, n] of renames) {
    filesAfter.delete(o);
    filesAfter.add(n);
  }
  for (const d of needs) filesAfter.add(d ? `${d}/index.md` : "index.md");
  if (needs.size) filesAfter.add("log.md");
  const hasIndex = (dir) => filesAfter.has(dir ? `${dir}/index.md` : "index.md");

  // git (lazy): the repository for links that leave the bundle, and the
  // commit dates for missing timestamps.
  let git;
  const gitInfo = () => (git === undefined ? (git = probeGit(abs)) : git);
  let repo;
  const repoOf = () => {
    if (repo) return repo;
    const g = gitInfo();
    repo = g
      ? { abs: g.top, prefix: encodePath(g.prefix.replace(/\/$/, "")) }
      : { abs: dirname(abs), prefix: encodePath(basename(abs)) };
    return repo;
  };
  let dates;
  const commitIso = (oldRel) => {
    if (!dates) dates = commitDates(abs, gitInfo());
    const ms = dates.get(oldRel);
    return ms === undefined ? null : isoSeconds(ms);
  };

  // The raw (still %-encoded) bundle path a normalized raw path lands on after
  // this run (folder → its index.md, renamed name → index.md), or null.
  const locate = (rawPath) => {
    // posix.normalize writes the root as "." or "./".
    let raw = rawPath === "." || rawPath === "./" ? "" : rawPath;
    const slash = raw.endsWith("/");
    if (slash) raw = raw.slice(0, -1);
    const dec = decodePath(raw);
    if (dec === null) return null;
    if (dirSet.has(dec)) return hasIndex(dec) ? (raw ? `${raw}/index.md` : "index.md") : null;
    if (slash) return null;
    if (renames.has(dec)) return `${raw.slice(0, raw.lastIndexOf("/") + 1)}index.md`;
    return filesAfter.has(dec) ? raw : null;
  };

  // Decides one link of `fileRel` (AC-7, AC-8) and records broken/outside.
  const linkDecider = (body, fileRel, report) => (L) => {
    const href = L.href;
    const kind = hrefKind(href);
    if (kind !== "absolute" && kind !== "relative") return null;
    if (kind === "absolute" && href.startsWith("/_blob/")) return null;
    const { path, suffix } = splitHref(href);
    if (kind === "absolute") {
      const norm = posix.normalize(path.slice(1) || ".");
      const at = inside(norm) === null ? null : locate(norm);
      if (at === null) {
        report.broken.push({ file: fileRel, href });
        return null;
      }
      return at === (norm === "." ? "" : norm) ? null : { dest: `/${at}${suffix}` };
    }
    if (path === "") return { dest: `/${encodePath(fileRel)}${suffix}` };
    let bundleRaw = posix.normalize(posix.join(encodePath(folderOf(fileRel)) || ".", path));
    if (inside(bundleRaw) === null) {
      const { abs: repoAbs, prefix } = repoOf();
      const repoRaw = posix.normalize(posix.join(prefix || ".", bundleRaw));
      if (repoRaw === ".." || repoRaw.startsWith("../")) {
        report.broken.push({ file: fileRel, href });
        return null;
      }
      const under = prefix === "" ? repoRaw : repoRaw === prefix || repoRaw === `${prefix}/` ? "." : repoRaw.startsWith(`${prefix}/`) ? repoRaw.slice(prefix.length + 1) : null;
      if (under === null) {
        const dec = decodePath(repoRaw);
        if (dec === null || !existsSync(join(repoAbs, dec))) {
          report.broken.push({ file: fileRel, href });
          return null;
        }
        report.outside.push({ file: fileRel, href, path: dec });
        const shown = body.slice(L.textStart, L.textEnd).replaceAll("`", "");
        return { plain: shown === dec ? "" : ` (\`${dec}\`)` };
      }
      bundleRaw = under;
    }
    const at = locate(bundleRaw);
    if (at === null) {
      report.broken.push({ file: fileRel, href });
      return null;
    }
    return { dest: `/${at}${suffix}` };
  };
  const rewrite = (body, fileRel, report) => {
    const { kind } = scanMarkdown(body);
    const links = findLinks(body, kind);
    if (!links.length) return body;
    return renderLinks(body, links, 0, body.length, linkDecider(body, fileRel, report));
  };

  // Bundle paths the links of `body` (in folder `dir`) point at.
  const linkedTargets = (body, dir) => {
    const out = new Set();
    for (const L of findLinks(body)) {
      const kind = hrefKind(L.href);
      if (kind !== "absolute" && kind !== "relative") continue;
      const { path } = splitHref(L.href);
      const dec = decodePath(kind === "absolute" ? path.slice(1) : path);
      if (dec === null) continue;
      const joined = kind === "absolute" ? posix.normalize(dec || ".") : posix.normalize(posix.join(dir || ".", dec || "."));
      const p = inside(joined.endsWith("/") ? joined.slice(0, -1) : joined);
      if (p === null) continue;
      out.add(dirSet.has(p) || joined.endsWith("/") ? (p ? `${p}/index.md` : "index.md") : p);
    }
    return out;
  };

  const broken = [];
  const outside = [];
  const invalid = [];
  const skipped = new Set();
  // Files whose final text the swap altered; `anonymized` keeps those the run
  // writes (a file whose bytes already hold the swapped text is not listed).
  const swapped = new Set();

  const finish = (rel, content) => {
    if (!anonymize) return content;
    if (allowed.has(rel)) {
      if (findPii(content).length) skipped.add(rel);
      return content;
    }
    const out = anonymizeText(content);
    if (out !== content) swapped.add(rel);
    return out;
  };

  // What a listing shows of a finalized file.
  const infoOf = (rel, content) => {
    const p = parseFrontmatter(content);
    const d = p.data ?? {};
    const title = filled(d.title) ?? stem(rel);
    return {
      title,
      description: filled(d.description) ?? title,
      type: filled(d.type) ?? typeFor(rel),
      ms: timestampInstant(d.timestamp),
      body: p.data ? p.body : content,
    };
  };

  // Read and classify. A file whose bytes are not UTF-8 is invalid like one
  // with a BOM or a `\r` — left as it is, never decoded with U+FFFD and written
  // back — unless the script owns it (log.md, a generated index.md), which is
  // regenerated whole; `r.raw` then holds the U+FFFD reading, only to classify.
  for (const r of records) {
    const file = join(abs, r.oldRel);
    let bytes;
    try {
      bytes = readFileSync(file);
      r.mode = statSync(file).mode & 0o7777;
    } catch {
      throw new Error(`${LABEL}: could not read ${r.oldRel}`);
    }
    const decoded = decodeUtf8(bytes);
    r.raw = decoded.text;
    r.badBytes = decoded.error;
    if (r.rel === "log.md") r.role = "log";
    else if (r.base === "index.md" && isGeneratedIndex(r.raw)) r.role = "generated";
    else {
      r.role = r.base === "index.md" ? "curated" : "regular";
      r.parsed = parseFrontmatter(r.raw);
      const invalidAt = earliestLine(r.badBytes, r.parsed.error);
      if (invalidAt) r.invalid = invalidAt;
      else if (r.role === "curated") {
        r.markers = blockMarkers(r.parsed.data ? r.parsed.body : r.raw, bodyOffset(r.raw, r.parsed));
        if (r.markers.error) r.invalid = r.markers.error;
      }
    }
  }
  const byRel = new Map(records.map((r) => [r.rel, r]));
  const indexInfo = new Map();

  // The fields a converted file lacks, in the canonical order (AC-1 to AC-6).
  const missingFields = (r, data, body, firstOutside) => {
    const md = mdLines(body);
    const adds = [];
    const derivedTitle = blank(data.title) ? deriveTitle(md, r.rel) : null;
    const title = filled(data.title) ?? derivedTitle ?? deriveTitle(md, r.rel);
    if (blank(data.type)) adds.push(["type", typeFor(r.rel)]);
    if (derivedTitle !== null) adds.push(["title", derivedTitle]);
    if (blank(data.description)) adds.push(["description", deriveDescription(md) ?? title]);
    if (!Object.hasOwn(data, "tags")) {
      const tags = deriveTags(md, r.rel);
      if (tags.length) adds.push(["tags", tags]);
    }
    if (blank(data.resource) && firstOutside) adds.push(["resource", firstOutside]);
    if (blank(data.timestamp)) {
      const date = dateBullet(md);
      adds.push(["timestamp", commitIso(r.oldRel) ?? (date ? `${date}T00:00:00Z` : nowIso)]);
    }
    return adds;
  };

  // The file with its frontmatter completed and its body replaced (AC-6).
  const assemble = (r, adds, newBody) => {
    const lines = adds.map(([k, v]) => [k, fieldLine(k, v)]);
    if (!r.parsed.data) return `---\n${lines.map((x) => x[1]).join("\n")}\n---\n${newBody}`;
    if (!lines.length && newBody === r.parsed.body) return r.raw;
    const all = r.raw.split("\n");
    const block = all.slice(1, all.indexOf("---", 1));
    const appended = [];
    for (const [key, line] of lines) {
      const at = block.findIndex((l) => l === `${key}:` || l.startsWith(`${key}: `));
      if (at >= 0) block[at] = line;
      else appended.push(line);
    }
    return `---\n${[...block, ...appended].join("\n")}\n---\n${newBody}`;
  };

  const finalizeInvalid = (r) => {
    invalid.push({ file: r.rel, detail: r.invalid });
    r.text = r.raw;
    if (anonymize && allowed.has(r.rel) && findPii(r.raw).length) skipped.add(r.rel);
  };

  // Whether a regular or curated doc changed in the item (AC-24) once this run
  // writes `text`: it changed on disk since the base, its path is new (a
  // legacy name renamed), or the run itself changes it beyond the timestamp
  // and the link targets — so one --stamp run is a fixed point (R-1). A file
  // that is not at the base and not in the changes is ignored by git: never.
  const changedInItem = (r, text) => {
    if (item.paths.has(r.oldRel) || r.oldRel !== r.rel) return true;
    if (text === r.raw || !item.inBase(r.oldRel)) return false;
    return comparableText(text) !== comparableText(r.raw);
  };

  // AC-8: the final text of a regular or curated doc, stamped with `now` when
  // it is a candidate — changed in the item, with a timestamp that was
  // missing, empty, invalid or not after the base instant (a future one
  // stays).
  const stamped = (r, text) => {
    if (!item) return text;
    const prior = r.parsed.data ? r.parsed.data.timestamp : undefined;
    const ms = timestampInstant(prior);
    if (ms !== null && ms > item.instant) return text;
    return changedInItem(r, text) ? withTimestamp(text, nowIso) : text;
  };

  const finalizeRegular = (r) => {
    if (r.invalid) return finalizeInvalid(r);
    const data = r.parsed.data ?? {};
    const body = r.parsed.data ? r.parsed.body : r.raw;
    const local = { broken: [], outside: [] };
    const newBody = rewrite(body, r.rel, local);
    broken.push(...local.broken);
    outside.push(...local.outside.map(({ file, href }) => ({ file, href })));
    const adds = missingFields(r, data, body, local.outside[0]?.path);
    r.text = stamped(r, finish(r.rel, assemble(r, adds, newBody)));
    r.info = infoOf(r.rel, r.text);
  };

  // The entries an index of `dir` lists: converted siblings (not invalid) and
  // the index of each subfolder that needs one, in byte order of name.
  const children = (dir) => {
    const out = [];
    for (const r of records) {
      if (r.dir !== dir || r.base === "index.md" || r.rel === "log.md") continue;
      if (r.invalid || !r.info) continue;
      out.push({ name: r.base, rel: r.rel, title: r.info.title, description: r.info.description, ms: r.info.ms });
    }
    if (dir === "") {
      const log = byRel.get("log.md");
      out.push({ name: "log.md", rel: "log.md", title: LOG_TITLE, description: LOG_DESCRIPTION, ms: log?.info?.ms ?? null });
    }
    for (const sub of needs) {
      if (sub === "" || folderOf(sub) !== dir) continue;
      const info = indexInfo.get(sub) ?? { title: indexTitle(`/${sub}/`), description: indexTitle(`/${sub}/`), ms: null };
      out.push({ name: baseOf(sub), rel: `${sub}/index.md`, ...info });
    }
    return out.sort((a, b) => byteCompare(a.name, b.name));
  };
  const entryLine = (c) => `- [${entryText(c.title)}](/${encodePath(c.rel)}) — ${entryText(c.description)}`;
  const maxIso = (items, fallback) => {
    let best = null;
    for (const it of items) if (it.ms !== null && it.ms !== undefined && (best === null || it.ms > best)) best = it.ms;
    return best === null ? fallback : isoSeconds(best);
  };

  const finalizeCurated = (r) => {
    if (r.invalid) {
      finalizeInvalid(r);
      return;
    }
    const data = r.parsed.data ?? {};
    const body = r.parsed.data ? r.parsed.body : r.raw;
    const curated = curatedPart(body, r.markers);
    const local = { broken: [], outside: [] };
    let newBody = rewrite(curated, r.rel, local);
    broken.push(...local.broken);
    outside.push(...local.outside.map(({ file, href }) => ({ file, href })));
    const linked = linkedTargets(newBody, r.dir);
    const missing = children(r.dir).filter((c) => !linked.has(c.rel));
    if (missing.length) {
      const head = newBody.replace(/\n+$/, "");
      newBody = `${head}${head.trim() ? "\n\n" : ""}${BLOCK_START}\n${missing.map(entryLine).join("\n")}\n${BLOCK_END}\n`;
    }
    const adds = missingFields(r, data, curated, local.outside[0]?.path);
    // A curated index is stamped by the rule of any doc (AC-8 j).
    r.text = stamped(r, finish(r.rel, assemble(r, adds, newBody)));
    r.info = infoOf(r.rel, r.text);
  };

  const generatedText = (dir) => {
    const list = children(dir);
    const where = dir ? `/${dir}/` : "/";
    const fm = [
      "type: Index",
      `title: ${quoted(indexTitle(where))}`,
      `description: ${quoted(indexDescription(where))}`,
      `timestamp: ${maxIso(list, nowIso)}`,
    ];
    const lines = list.map(entryLine);
    return `---\n${fm.join("\n")}\n---\n${GEN_MARK}\n\n# ${indexTitle(where)}\n${lines.length ? `\n${lines.join("\n")}\n` : ""}`;
  };

  const created = [];
  const finalizeGenerated = (dir, r) => {
    const rel = dir ? `${dir}/index.md` : "index.md";
    const content = finish(rel, generatedText(dir));
    if (r) {
      r.text = content;
      r.info = infoOf(rel, content);
    } else {
      const nr = { oldRel: null, rel, dir, base: "index.md", role: "generated", raw: null, text: content };
      nr.info = infoOf(rel, content);
      created.push(nr);
    }
    const info = r ? r.info : created.at(-1).info;
    indexInfo.set(dir, { title: info.title, description: info.description, ms: info.ms });
  };

  const finalizeLog = () => {
    const items = [];
    for (const r of records) {
      const top = topOf(r.rel);
      if (!ITEM_TYPES[top] || r.base === "index.md" || r.invalid || !r.info) continue;
      const date = dateBullet(mdLines(r.info.body));
      if (date) items.push({ date, rel: r.rel, ...r.info });
    }
    items.sort((a, b) => (a.date === b.date ? byteCompare(a.rel, b.rel) : a.date < b.date ? 1 : -1));
    const listed = items.slice(0, LOG_MAX);
    let ts = maxIso(listed, null);
    if (ts === null) {
      const all = [...records, ...created].filter((r) => r.info && r.rel !== "log.md");
      ts = maxIso(all.map((r) => r.info), nowIso);
    }
    const lines = listed.map((it) => `- ${it.date} · ${entryText(it.type)} · [${entryText(it.title)}](/${encodePath(it.rel)})`);
    const content = finish(
      "log.md",
      `---\ntype: Guide\ntitle: ${quoted(LOG_TITLE)}\ndescription: ${quoted(LOG_DESCRIPTION)}\ntimestamp: ${ts}\n---\n# ${LOG_TITLE}\n\n${lines.length ? lines.join("\n") : `_(${tr("okf.noItems")})_`}\n`,
    );
    const r = byRel.get("log.md");
    if (r) {
      r.text = content;
      r.info = infoOf("log.md", content);
    } else {
      const nr = { oldRel: null, rel: "log.md", dir: "", base: "log.md", role: "log", raw: null, text: content };
      nr.info = infoOf("log.md", content);
      created.push(nr);
      byRel.set("log.md", nr);
    }
  };

  const finalizeIndex = (dir) => {
    const r = byRel.get(dir ? `${dir}/index.md` : "index.md");
    if (r && r.role === "curated") {
      finalizeCurated(r);
      const info = r.info ?? { title: indexTitle(`/${dir}/`), description: indexTitle(`/${dir}/`), ms: null };
      indexInfo.set(dir, { title: info.title, description: info.description, ms: info.ms });
    } else finalizeGenerated(dir, r);
  };

  // Bottom-up: a folder's index needs its files and its subfolders' indexes;
  // the root last, with log.md (whose fallback timestamp reads the bundle).
  const order = [...needs].sort((a, b) => depth(b) - depth(a) || byteCompare(a, b));
  for (const dir of order) {
    for (const r of records) if (r.dir === dir && r.role === "regular") finalizeRegular(r);
    if (dir !== "") {
      finalizeIndex(dir);
      continue;
    }
    const rootIndex = byRel.get("index.md");
    if (rootIndex && rootIndex.role === "curated") {
      finalizeIndex("");
      finalizeLog();
    } else {
      finalizeLog();
      finalizeIndex("");
    }
  }

  // What changed. A file's text is written when it is new, differs from the
  // bytes on disk, or replaces bytes that were not UTF-8 (whose U+FFFD reading
  // may equal it); an invalid file is never written, at most renamed.
  const writes = [];
  const anonymized = [];
  for (const r of [...records, ...created]) {
    if (r.text === undefined) continue;
    r.dirty = r.raw === null || r.text !== r.raw || Boolean(r.badBytes && !r.invalid);
    if (r.dirty || r.oldRel !== r.rel) writes.push(r);
    if (r.dirty && swapped.has(r.rel)) anonymized.push(r.rel);
  }
  if (!check) {
    for (const w of writes) {
      if (w.oldRel && w.oldRel !== w.rel) renameSync(join(abs, w.oldRel), join(abs, w.rel));
      if (w.dirty) atomicWrite(join(abs, w.rel), w.text, w.raw === null ? undefined : w.mode);
    }
  }

  const byFileThen = (key) => (a, b) => byteCompare(a.file, b.file) || byteCompare(a[key], b[key]);
  const changedFiles = writes.map((w) => w.rel).sort(byteCompare);
  return {
    changed: changedFiles.length,
    files: changedFiles,
    broken: broken.sort(byFileThen("href")),
    outside: outside.sort(byFileThen("href")),
    invalid: invalid.sort(byFileThen("detail")),
    anonymized: anonymized.sort(byteCompare),
    anonymizeSkipped: [...skipped].sort(byteCompare),
  };
}

// ------------------------------------------------------------------ CLI

const USAGE = "usage: okf-migrate.mjs [--root <dir>] [--check] [--anonymize] [--stamp]";

function parseArgs(argv) {
  const out = { root: null, check: false, anonymize: false, stamp: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--check") out.check = true;
    else if (a === "--anonymize") out.anonymize = true;
    else if (a === "--stamp") out.stamp = true;
    else if (a === "--root") {
      const v = argv[i + 1];
      if (out.root !== null || v === undefined || v.startsWith("--")) return null;
      out.root = v;
      i++;
    } else return null;
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args) {
    process.stderr.write(`${USAGE}\n`);
    process.exitCode = 2;
    return;
  }
  let res;
  try {
    const root = args.root ?? defaultRoot(LABEL);
    res = migrateBundle({ root, check: args.check, anonymize: args.anonymize, stamp: args.stamp });
  } catch (e) {
    process.stderr.write(`${errorLine(e, LABEL)}\n`);
    process.exitCode = 2;
    return;
  }
  process.stdout.write(`${JSON.stringify(res)}\n`);
  process.exitCode = res.invalid.length || (args.check && res.changed > 0) ? 1 : 0;
}

import { runAsMain } from "./run-as-main.mjs";
const mainArgv1 = process.argv[1];
const mainUrl = import.meta.url;
if (runAsMain(mainArgv1, mainUrl)) {
  try {
    main();
  } catch {
    process.stderr.write(`${LABEL}: internal error\n`);
    process.exitCode = 2;
  }
}
