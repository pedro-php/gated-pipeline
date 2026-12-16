#!/usr/bin/env node
// OKF validator (features docs-open-knowledge-format and pipeline-writes-okf).
// Checks that `docs/` is an Open Knowledge Format bundle: a YAML frontmatter
// on every converted file (`type`, `title`, `description`, `timestamp`,
// optional `tags`/`resource`), root-absolute internal links that resolve, an
// `index.md` per folder that links every converted sibling, no phone, e-mail,
// CPF or CNPJ outside the exception list `.okf-pii-allow.json` (each entry
// with the exact count it allows), and — for the docs the item changed since
// its base — a description written by hand.
//
//   node .claude/hooks/okf-check.mjs [--root <dir>] [--structure]   → {"ok":…,"errors":[…]}
//
// Exit 0 when ok, 1 with errors, 2 (stdout empty) for a bad root, an unknown
// flag, an unreadable file or an internal error. It never writes. Reports
// carry paths, rule names, field names and line numbers only — never the
// content of a file (a link target holding personal data is reported as
// `line <n>`).
//
// Converted = every `.md` of the bundle, at any depth, outside a name or a
// folder that starts with `.` and outside symbolic links. Everything else is
// ignored.
//
// Modes: full (default) runs every rule; structure (`--structure`) leaves out
// FINISH_ONLY_RULES — what the `docs` stage regenerates or writes — and is
// what the gate checks in every round.
//
// "Changed in the item" (changedSinceBase): new since `git merge-base HEAD
// development`, or a text that differs from the base once the frontmatter
// `timestamp:` line and the internal link targets are set aside. Without git,
// the local ref or a merge base there is no base, and the rule that needs it
// (description-mechanical) does not apply.
//
// Besides the Interface (checkBundle, parseFrontmatter, findPii, OKF_TYPES,
// isConvertedPath, descriptionProblems, changedSinceBase, okfStatus and the
// rule lists), this module exports the readers shared with
// scripts/okf-migrate.mjs, so the migration and the validator read markdown,
// links, paths, personal data and the base with one ruler.

import { engineProject, engineScript, findProjectRoot, okfEnabled, okfMigrateScript } from "./plugin-root.mjs";
import { loadConfig, treeBase } from "./config.mjs";
import { spawnSync } from "node:child_process";
import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import { L } from "./locale.mjs";
import { fileURLToPath } from "node:url";

export const OKF_TYPES = ["Feature", "Fix", "Hotfix", "Retire", "Module", "Contract", "Convention", "Guide", "Index", "Template", "Report", "Prompt", "Minutes", "Analysis"];

// What the `docs` stage regenerates (indexes) or writes (the description): the
// gate's structure mode leaves them to `wf.mjs finish`.
export const FINISH_ONLY_RULES = ["index-missing", "index-incomplete", "description-mechanical"];
// What leaves the item doc outside OKF or would force an edit of its frozen
// sections: `wf.mjs spec-question` refuses on them.
export const SPEC_BLOCKING_RULES = ["frontmatter-missing", "frontmatter-invalid", "link-relative", "link-broken", "pii-suspect"];
// The description `wf.mjs start` seeds; the `docs` stage replaces it.
export const PROVISIONAL_DESCRIPTION = "Provisional description: replace it with one English sentence on what the item delivers.";

export const ALLOW_FILE = ".okf-pii-allow.json";
// The first non-empty line of the body of an index.md the script generated.
export const GEN_MARK = "<!-- okf:generated -->";
const LEGACY_INDEX = /^(index|readme)\.md$/i;
const DESCRIPTION_MAX = 200;
const FINISH_ONLY = new Set(FINISH_ONLY_RULES);

// ------------------------------------------------------------------ ordering

// Byte order of the UTF-8 encodings (never localeCompare).
export function byteCompare(a, b) {
  if (a === b) return 0;
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

// ------------------------------------------------------------------ bundle tree

// The regular files and folders below `absRoot` (relative, `/`-separated),
// in byte order. Names starting with `.` and symbolic links are skipped and
// never followed. Folders are '' (the root) or 'a/b'.
export function walkBundle(absRoot) {
  const files = [];
  const dirs = [""];
  const stack = [""];
  while (stack.length) {
    const rel = stack.pop();
    for (const e of readdirSync(join(absRoot, rel), { withFileTypes: true })) {
      if (e.name.startsWith(".")) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        dirs.push(r);
        stack.push(r);
      } else if (e.isFile()) files.push(r);
    }
  }
  files.sort(byteCompare);
  dirs.sort(byteCompare);
  return { files, dirs };
}

// Whether the relative path is a converted file: an exact `.md` extension and
// no segment (file or folder name) that starts with `.`. Symbolic links never
// reach here: walkBundle does not list them.
export function isConvertedPath(rel) {
  if (typeof rel !== "string" || !rel.endsWith(".md")) return false;
  return !rel.split("/").some((seg) => seg === "" || seg.startsWith("."));
}

export const folderOf = (rel) => {
  const i = rel.lastIndexOf("/");
  return i < 0 ? "" : rel.slice(0, i);
};
export const baseOf = (rel) => rel.slice(rel.lastIndexOf("/") + 1);
export const isLegacyIndexName = (name) => LEGACY_INDEX.test(name) && name !== "index.md";

// Every folder ('' = root) that holds, directly or below, one of `rels`.
export function foldersNeedingIndex(rels) {
  const out = new Set();
  for (const rel of rels) {
    let dir = folderOf(rel);
    for (;;) {
      if (out.has(dir)) break;
      out.add(dir);
      if (dir === "") break;
      dir = folderOf(dir);
    }
  }
  return out;
}

// Throws (exit 2 condition) unless `abs` is an existing real folder.
export function assertRoot(abs, label) {
  let st;
  try {
    st = lstatSync(abs);
  } catch {
    throw new Error(`${label}: root does not exist: ${abs}`);
  }
  if (st.isSymbolicLink()) throw new Error(`${label}: the root is a symbolic link: ${abs}`);
  if (!st.isDirectory()) throw new Error(`${label}: the root is not a folder: ${abs}`);
}

// The stderr line of an exit-2 error: our own messages (they name paths
// only), else the code and path of a file-system error, never a message that
// could quote a file.
export function errorLine(e, label) {
  if (e instanceof Error && e.message.startsWith(`${label}:`)) return e.message;
  if (e && typeof e === "object" && typeof e.code === "string") return `${label}: internal error: ${e.code}${typeof e.path === "string" ? ` ${e.path}` : ""}`;
  return `${label}: internal error`;
}

// `<git toplevel of cwd>/docs`; throws outside git.
export function defaultRoot(label, cwd = process.cwd()) {
  const r = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8" });
  if (r.error || r.status !== 0 || !r.stdout.trim()) throw new Error(`${label}: not inside a git repository; use --root <dir>`);
  return join(r.stdout.trim(), "docs");
}

// ------------------------------------------------------------------ timestamps

const TS_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|([+-])(\d{2}):(\d{2}))$/;

export function isCalendarDate(y, m, d) {
  if (m < 1 || m > 12 || d < 1) return false;
  const days = [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return d <= days[m - 1];
}

// The instant (ms) of a complete ISO 8601 date-time, or null when the text is
// not one (missing zone, impossible date, 24:00, leap second, +0300, …).
export function timestampInstant(text) {
  if (typeof text !== "string") return null;
  const m = TS_RE.exec(text);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = [m[1], m[2], m[3], m[4], m[5], m[6]].map(Number);
  if (!isCalendarDate(y, mo, d) || h > 23 || mi > 59 || s > 59) return null;
  let offset = 0;
  if (m[8] !== "Z") {
    const oh = Number(m[10]);
    const om = Number(m[11]);
    if (oh > 23 || om > 59) return null;
    offset = (m[9] === "-" ? -1 : 1) * (oh * 60 + om);
  }
  const ms = m[7] ? Math.floor(Number(`0${m[7]}`) * 1000) : 0;
  return Date.UTC(y, mo - 1, d, h, mi, s, ms) - offset * 60000;
}

// `AAAA-MM-DDTHH:MM:SSZ` of an instant.
export const isoSeconds = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

// ------------------------------------------------------------------ frontmatter

// One scalar of the accepted YAML subset → its text, or null when malformed.
function scalarValue(v) {
  if (v.startsWith('"')) {
    if (!/^"(?:[^"\\]|\\.)*"$/s.test(v)) return null;
    try {
      const s = JSON.parse(v);
      return typeof s === "string" ? s : null;
    } catch {
      return null;
    }
  }
  if (v.startsWith("'")) {
    const m = /^'((?:[^']|'')*)'$/s.exec(v);
    return m ? m[1].replaceAll("''", "'") : null;
  }
  if (v.startsWith("#") || v.includes(": ")) return null;
  return v;
}

// `[…]` on one line → list of texts, or null when malformed.
function inlineList(v) {
  if (!v.endsWith("]")) return null;
  const inner = v.slice(1, -1);
  if (inner.trim() === "") return [];
  const raw = [];
  let cur = "";
  let quote = null;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote === '"') {
      cur += ch;
      if (ch === "\\" && i + 1 < inner.length) cur += inner[++i];
      else if (ch === '"') quote = null;
    } else if (quote === "'") {
      cur += ch;
      if (ch === "'") {
        if (inner[i + 1] === "'") cur += inner[++i];
        else quote = null;
      }
    } else if (ch === '"' || ch === "'") {
      if (cur.trim() !== "") return null;
      quote = ch;
      cur += ch;
    } else if (ch === ",") {
      raw.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (quote) return null;
  raw.push(cur);
  const items = [];
  for (const part of raw) {
    const t = part.trim();
    if (t === "") return null;
    if (t.startsWith('"') || t.startsWith("'")) {
      const s = scalarValue(t);
      if (s === null) return null;
      items.push(s);
    } else {
      if (/[,[\]#"']/.test(t)) return null;
      items.push(t);
    }
  }
  return items;
}

function lineOfOffset(text, offset) {
  let n = 1;
  for (let i = text.indexOf("\n"); i >= 0 && i < offset; i = text.indexOf("\n", i + 1)) n++;
  return n;
}

// ------------------------------------------------------------------ bytes

// Strict UTF-8 that keeps a BOM in the text (parseFrontmatter reports it).
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// The text of a file's bytes: { text, error: null } when they are UTF-8, else
// { text, error: "line <n>" } with the line of the first invalid byte and the
// text read with U+FFFD in each bad place — a reading for reports only, never
// to be written back. A newline byte is never inside a valid sequence, so
// decoding line by line finds the same first error as decoding the whole.
export function decodeUtf8(bytes) {
  try {
    return { text: UTF8.decode(bytes), error: null };
  } catch {
    let line = 1;
    for (let start = 0; start < bytes.length; line++) {
      const nl = bytes.indexOf(0x0a, start);
      const end = nl < 0 ? bytes.length : nl;
      try {
        UTF8.decode(bytes.subarray(start, end));
      } catch {
        break;
      }
      start = end + 1;
    }
    return { text: Buffer.from(bytes).toString("utf8"), error: `line ${line}` };
  }
}

// The earliest of some `line <n>` details (null ones skipped), or null.
export function earliestLine(...details) {
  let best = null;
  for (const d of details) if (d && (best === null || Number(d.match(/\d+$/)) < Number(best.match(/\d+$/)))) best = d;
  return best;
}

// The leading frontmatter block of `text`.
//   no block      → { data: null, body: text, error: null }
//   invalid block → { data: null, body: text, error: "line <n>" }
//   valid block   → { data, body, error: null }; data maps key → text (quotes
//                   decoded, plain values trimmed, empty = "") or list of texts;
//                   body = the text after the closing `---` line.
// A BOM or a `\r` anywhere is invalid (the first line that has one); only a
// file whose line 1 is exactly `---` has a block. Never throws.
export function parseFrontmatter(text) {
  const t = typeof text === "string" ? text : String(text ?? "");
  const bad = (n) => ({ data: null, body: t, error: `line ${n}` });
  if (t.charCodeAt(0) === 0xfeff) return bad(1);
  const cr = t.indexOf("\r");
  if (cr >= 0) return bad(lineOfOffset(t, cr));
  if (!(t === "---" || t.startsWith("---\n"))) return { data: null, body: t, error: null };
  const lines = t.split("\n");
  const end = lines.indexOf("---", 1);
  if (end < 0) return bad(1);
  const data = {};
  const seen = new Set();
  let listKey = null;
  for (let i = 1; i < end; i++) {
    const line = lines[i];
    const n = i + 1;
    if (line.includes("\t")) return bad(n);
    const item = /^ {2}-(?: (.*))?$/.exec(line);
    if (item) {
      if (listKey === null) return bad(n);
      const v = (item[1] ?? "").trim();
      if (v === "" || v.startsWith("[")) return bad(n);
      const s = scalarValue(v);
      if (s === null) return bad(n);
      if (!Array.isArray(data[listKey])) data[listKey] = [];
      data[listKey].push(s);
      continue;
    }
    const kv = /^([a-z][a-z0-9_-]*):(.*)$/.exec(line);
    if (!kv) return bad(n);
    const [, key, rest] = kv;
    if (rest !== "" && !rest.startsWith(" ")) return bad(n);
    if (seen.has(key)) return bad(n);
    seen.add(key);
    const v = rest.trim();
    if (v === "") {
      data[key] = "";
      listKey = key;
      continue;
    }
    listKey = null;
    const value = v.startsWith("[") ? inlineList(v) : scalarValue(v);
    if (value === null) return bad(n);
    data[key] = value;
  }
  return { data, body: lines.slice(end + 1).join("\n"), error: null };
}

// ------------------------------------------------------------------ markdown

export const K_TEXT = 0;
export const K_CODE = 1;
export const K_COMMENT = 2;
export const K_FENCE = 3;

const FENCE_OPEN = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/;
// Lines that end a paragraph: a code span never crosses them.
const BLOCK_BREAK = /^(?:[ \t]*$| {0,3}(?:#{1,6}(?:[ \t]|$)|`{3,}|~{3,}|>|\||[-*+](?:[ \t]|$)|\d{1,9}[.)](?:[ \t]|$)))/;

function fenceOpen(line) {
  const m = FENCE_OPEN.exec(line);
  if (!m) return null;
  if (m[2][0] === "`" && m[3].includes("`")) return null;
  return { ch: m[2][0], len: m[2].length };
}

function fenceCloses(line, f) {
  const m = /^ {0,3}(`+|~+)[ \t]*$/.exec(line);
  return Boolean(m && m[1][0] === f.ch && m[1].length >= f.len);
}

// Line starts of `text` (offsets).
export function lineStarts(text) {
  const out = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) out.push(i + 1);
  return out;
}

// What every character of `text` is: plain text, code span, HTML comment or
// fenced block (a fence is a line with ≤ 3 spaces and ``` or ~~~, closed by
// the same character at least as long, or open to the end of the file). Code
// spans close on a backtick run of the same length before the paragraph ends.
export function scanMarkdown(text) {
  const n = text.length;
  const kind = new Uint8Array(n);
  const starts = lineStarts(text);
  const lineEnd = (li) => (li + 1 < starts.length ? starts[li + 1] - 1 : n);
  const lineText = (li) => text.slice(starts[li], lineEnd(li));
  const mark = (a, b, k) => kind.fill(k, a, Math.min(b, n));
  let fence = null;
  let i = 0;
  for (let li = 0; li < starts.length; li++) {
    const ls = starts[li];
    const le = lineEnd(li);
    if (i > le) continue;
    if (i <= ls) {
      i = ls;
      const line = lineText(li);
      if (fence) {
        mark(ls, le + 1, K_FENCE);
        if (fenceCloses(line, fence)) fence = null;
        i = le + 1;
        continue;
      }
      const f = fenceOpen(line);
      if (f) {
        fence = f;
        mark(ls, le + 1, K_FENCE);
        i = le + 1;
        continue;
      }
    }
    while (i < le) {
      const ch = text.charCodeAt(i);
      if (ch === 92 /* \ */) {
        i += 2;
        continue;
      }
      if (ch === 60 /* < */ && text.startsWith("<!--", i)) {
        const c = text.indexOf("-->", i + 4);
        const end = c < 0 ? n : c + 3;
        mark(i, end, K_COMMENT);
        i = end;
        continue;
      }
      if (ch === 96 /* ` */) {
        let r = 0;
        while (text.charCodeAt(i + r) === 96) r++;
        const close = codeSpanClose(text, i + r, r, li, starts, lineEnd);
        if (close < 0) {
          i += r;
          continue;
        }
        mark(i, close + r, K_CODE);
        i = close + r;
        continue;
      }
      i++;
    }
    if (i === le) i = le + 1;
  }
  return { kind, starts };
}

// The offset of the backtick run of exactly `r` that closes a code span opened
// on line `li`, searching from `from` up to the end of the paragraph; -1 when
// there is none (the opening backticks are then literal).
function codeSpanClose(text, from, r, li, starts, lineEnd) {
  let limit = lineEnd(li);
  if (!HEADING.test(text.slice(starts[li], limit))) {
    for (let k = li + 1; k < starts.length; k++) {
      if (BLOCK_BREAK.test(text.slice(starts[k], lineEnd(k)))) break;
      limit = lineEnd(k);
    }
  }
  let j = from;
  while (j < limit) {
    const at = text.indexOf("`", j);
    if (at < 0 || at >= limit) return -1;
    let m = 0;
    while (text.charCodeAt(at + m) === 96) m++;
    if (m === r) return at;
    j = at + m;
  }
  return -1;
}

// Whether the line after the newline at `nl` is blank (only spaces and tabs).
function blankAfter(text, nl) {
  let j = nl + 1;
  while (j < text.length && (text[j] === " " || text[j] === "\t")) j++;
  return j >= text.length || text[j] === "\n";
}

function escapedAt(text, i) {
  let b = 0;
  while (i - 1 - b >= 0 && text.charCodeAt(i - 1 - b) === 92) b++;
  return b % 2 === 1;
}

// One inline link `[text](dest "title")` / image `![alt](dest)` opening at the
// `[` in `i`, or null. `href` is the destination: for `<dest>` the text between
// the brackets (`bracketed`), while destStart/destEnd span the brackets.
function linkAt(text, kind, i) {
  const n = text.length;
  let depth = 0;
  let j = i;
  for (; j < n; j++) {
    const k = kind[j];
    if (k === K_FENCE) return null;
    if (k !== K_TEXT) continue;
    const c = text[j];
    if (c === "\\") {
      j++;
      continue;
    }
    if (c === "\n") {
      if (blankAfter(text, j)) return null;
      continue;
    }
    if (c === "[") depth++;
    else if (c === "]") {
      depth--;
      if (depth === 0) break;
    }
  }
  if (j >= n) return null;
  const textEnd = j;
  let p = j + 1;
  if (text[p] !== "(" || kind[p] !== K_TEXT) return null;
  p++;
  while (text[p] === " " || text[p] === "\t") p++;
  const destStart = p;
  const bracketed = text[p] === "<";
  let q = p;
  if (bracketed) {
    q++;
    while (q < n && text[q] !== ">" && text[q] !== "\n" && text[q] !== "<") q += text[q] === "\\" ? 2 : 1;
    if (text[q] !== ">") return null;
    q++;
  } else {
    let paren = 0;
    while (q < n) {
      const c = text[q];
      if (c === "\\") {
        q += 2;
        continue;
      }
      if (c.charCodeAt(0) <= 32) break;
      if (c === "(") paren++;
      else if (c === ")") {
        if (paren === 0) break;
        paren--;
      }
      q++;
    }
  }
  const destEnd = q;
  for (let x = destStart; x < destEnd; x++) if (kind[x] !== K_TEXT) return null;
  let r = q;
  while (r < n && (text[r] === " " || text[r] === "\t" || (text[r] === "\n" && !blankAfter(text, r)))) r++;
  if (r > q && (text[r] === '"' || text[r] === "'" || text[r] === "(")) {
    const close = text[r] === "(" ? ")" : text[r];
    let s = r + 1;
    while (s < n && text[s] !== close) {
      if (text[s] === "\\") s++;
      else if (text[s] === "\n" && blankAfter(text, s)) return null;
      s++;
    }
    if (s >= n) return null;
    r = s + 1;
    while (r < n && (text[r] === " " || text[r] === "\t" || (text[r] === "\n" && !blankAfter(text, r)))) r++;
  }
  if (text[r] !== ")" || kind[r] !== K_TEXT) return null;
  const image = i > 0 && text[i - 1] === "!" && kind[i - 1] === K_TEXT && !escapedAt(text, i - 1);
  const href = bracketed ? text.slice(destStart + 1, destEnd - 1) : text.slice(destStart, destEnd);
  return { start: image ? i - 1 : i, textStart: i + 1, textEnd, destStart, destEnd, end: r + 1, image, bracketed, href };
}

// Every inline link and image of `text` outside code spans, fenced blocks and
// HTML comments, in order of position (an image inside a link text is listed
// after the link). HTML links and reference definitions are not links. The
// `href` of each is its destination without the `<…>` that may enclose it.
export function findLinks(text, kind = scanMarkdown(text).kind) {
  const out = [];
  const jump = new Map();
  for (let i = 0; i < text.length; i++) {
    const to = jump.get(i);
    if (to !== undefined) {
      i = to - 1;
      continue;
    }
    if (text.charCodeAt(i) !== 91 /* [ */ || kind[i] !== K_TEXT || escapedAt(text, i)) continue;
    const link = linkAt(text, kind, i);
    if (!link) continue;
    out.push(link);
    jump.set(link.textEnd, link.end);
  }
  return out;
}

// external | anchor | absolute | relative | empty
export function hrefKind(href) {
  if (href === "") return "empty";
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(href) || href.startsWith("//")) return "external";
  if (href.startsWith("#")) return "anchor";
  if (href.startsWith("/")) return "absolute";
  return "relative";
}

// `path?query#anchor` → { path, suffix }.
export function splitHref(href) {
  const at = href.search(/[?#]/);
  return at < 0 ? { path: href, suffix: "" } : { path: href.slice(0, at), suffix: href.slice(at) };
}

// Decodes `%xx` per segment; null when a segment does not decode or turns
// into `.`/`..`/a name with `/`.
export function decodePath(raw) {
  const out = [];
  for (const seg of raw.split("/")) {
    let d;
    try {
      d = decodeURIComponent(seg);
    } catch {
      return null;
    }
    if (d !== seg && (d === "." || d === ".." || d.includes("/"))) return null;
    out.push(d);
  }
  return out.join("/");
}

// A link destination outside `<…>` holds `(`/`)` only in balanced pairs, and
// encodeURIComponent leaves them as they are: a segment whose parentheses do
// not balance gets them as %28/%29 (decodePath turns them back); a balanced
// one keeps them as written. Balanced per segment, so the path stays balanced
// when a later join drops segments.
function parensBalance(s) {
  let depth = 0;
  for (const c of s) {
    if (c === "(") depth++;
    else if (c === ")" && --depth < 0) return false;
  }
  return depth === 0;
}

function encodeSegment(seg) {
  const enc = encodeURIComponent(seg);
  return parensBalance(enc) ? enc : enc.replaceAll("(", "%28").replaceAll(")", "%29");
}

export const encodePath = (rel) => rel.split("/").map(encodeSegment).join("/");

// A normalized bundle-relative path ('' = the root), or null when it leaves
// the bundle.
export function inside(p) {
  if (p === ".." || p.startsWith("../")) return null;
  return p === "." ? "" : p;
}

// ------------------------------------------------------------------ personal data

const PHONE_RE = new RegExp(
  [
    String.raw`(?<!\d)\((?<a1>[1-9][1-9])\) ?(?<b1>9?\d{4})[- ]?(?<c1>\d{4})(?!\d)`,
    String.raw`(?<!\d)\+?55[ -](?:\((?<a2>[1-9][1-9])\)|(?<a3>[1-9][1-9]))[ -](?<b2>9?\d{4})[- ]?(?<c2>\d{4})(?!\d)`,
    String.raw`(?<![A-Za-z0-9_-])\+?55(?<a4>[1-9][1-9])(?<b4>9\d{8}|\d{8})(?![A-Za-z0-9_-])`,
  ].join("|"),
  "gd",
);
// The last 8 subscriber digits of the synthetic phones the specs use (AC-4):
// 98765-4321, 91234-5678, 12345-6789 and 90000-000x, with or without the 9.
const SYNTHETIC_SUBSCRIBER = /^(?:87654321|12345678|23456789|0000000\d)$/;
const EMAIL_LOCAL = /[A-Za-z0-9._%+-]/;
const EMAIL_DOMAIN = /[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*\.[A-Za-z]{2,}/y;
// Chat-id domains of messaging gateways: an address there is a technical id, not a mailbox.
// A project adds its gateways' own in gated.config.json `okfTechDomains` (e.g. "s.whatsapp.net").
let techDomains = null;
function techDomain(d) {
  if (!techDomains) {
    let extra = [];
    try {
      extra = loadConfig(engineProject()).okfTechDomains ?? [];
    } catch {
      // a bad config fails loud where it is read for its own sake
    }
    techDomains = new Set(["g.us", "c.us", ...extra]);
  }
  return techDomains.has(d);
}
const RESERVED_DOMAINS = ["example.com", "example.org", "example.net", "exemplo.com"];
const RESERVED_TLDS = new Set(["example", "test", "invalid", "localhost", "service"]);
// A label of the domain, in any position but the last, that marks the
// address as an example (AC-5).
const EXAMPLE_LABELS = new Set(["example", "exemplo"]);

function emailExempt(domain) {
  const d = domain.toLowerCase();
  if (techDomain(d)) return true;
  if (RESERVED_DOMAINS.some((r) => d === r || d.endsWith(`.${r}`))) return true;
  const labels = d.split(".");
  if (labels.slice(0, -1).some((l) => EXAMPLE_LABELS.has(l))) return true;
  return RESERVED_TLDS.has(labels.at(-1));
}

// CPF and CNPJ (AC-29): formatted (no digit or `.` glued before, no digit
// after) or one run of 11 / 14 digits (nothing of [A-Za-z0-9_.-] glued before,
// nothing of [A-Za-z0-9_-] after — so ids, timestamps, UUIDs and 55… phones
// are not runs of the right length).
const DOC_RE = new RegExp(
  [
    String.raw`(?<![\d.])(?<cpf>\d{3}\.\d{3}\.\d{3}-\d{2})(?!\d)`,
    String.raw`(?<![\d.])(?<cnpj>\d{2}\.\d{3}\.\d{3}/\d{4}-\d{2})(?!\d)`,
    String.raw`(?<![A-Za-z0-9_.-])(?<run>\d{11}|\d{14})(?![A-Za-z0-9_-])`,
  ].join("|"),
  "g",
);
const CNPJ_WEIGHTS = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];

const checkDigit = (sum) => (sum % 11 < 2 ? 0 : 11 - (sum % 11));

// The two verifier digits of a CPF base (9 digits) or a CNPJ base (12 digits).
export function docVerifiers(kind, base) {
  const weight = kind === "cpf" ? (len, i) => len + 1 - i : (len, i) => CNPJ_WEIGHTS[CNPJ_WEIGHTS.length - len + i];
  const dv = (ds) => {
    let s = 0;
    for (let i = 0; i < ds.length; i++) s += (ds.charCodeAt(i) - 48) * weight(ds.length, i);
    return checkDigit(s);
  };
  const d1 = dv(base);
  return `${d1}${dv(`${base}${d1}`)}`;
}

// Whether the digits of a CPF/CNPJ with right verifiers are one of the
// synthetic forms: every digit equal, the example numbers of the docs, or the
// families the anonymization writes (CPF 999999…, CNPJ root 99999999).
function docSynthetic(kind, digits) {
  if (/^(\d)\1*$/.test(digits)) return true;
  if (kind === "cpf") return digits === "12345678909" || digits.startsWith("999999");
  return digits === "12345678000195" || digits.startsWith("99999999");
}

const range = ([a, b]) => Array.from({ length: b - a }, (_, k) => a + k);
const KIND_ORDER = { phone: 0, cpf: 1, cnpj: 2, email: 3 };

// Every phone, CPF and CNPJ (synthetic ones included, flagged) and every
// e-mail that is not technical, reserved or an example, in order of position:
//   { kind, start, end, line, synthetic, ddd: [offsets], sub: [offsets], digits }   phone
//   { kind, start, end, line, synthetic, at: [offsets of the digits], digits }       cpf, cnpj
//   { kind, start, end, line, synthetic: false }                                     email
// findPii is this, minus the synthetic ones; the migration's swap needs the
// offsets. A CPF/CNPJ whose verifiers are wrong is not one at all.
export function piiMatches(text) {
  const t = typeof text === "string" ? text : String(text ?? "");
  const out = [];
  PHONE_RE.lastIndex = 0;
  for (let m = PHONE_RE.exec(t); m; m = PHONE_RE.exec(t)) {
    const g = m.indices.groups;
    const dddAt = g.a1 ?? g.a2 ?? g.a3 ?? g.a4;
    const sub = g.b4 ? range(g.b4) : [...range(g.b1 ?? g.b2), ...range(g.c1 ?? g.c2)];
    const ddd = range(dddAt);
    const dddText = ddd.map((x) => t[x]).join("");
    const subText = sub.map((x) => t[x]).join("");
    const synthetic = (dddText === "11" && subText.startsWith(subText.length === 9 ? "99999" : "9999")) || SYNTHETIC_SUBSCRIBER.test(subText.slice(-8));
    out.push({ kind: "phone", start: m.index, end: m.index + m[0].length, synthetic, ddd, sub, digits: dddText + subText });
  }
  DOC_RE.lastIndex = 0;
  for (let m = DOC_RE.exec(t); m; m = DOC_RE.exec(t)) {
    const g = m.groups;
    const digits = m[0].replace(/\D/g, "");
    const kind = g.cpf !== undefined || (g.run !== undefined && digits.length === 11) ? "cpf" : "cnpj";
    const baseLen = kind === "cpf" ? 9 : 12;
    if (docVerifiers(kind, digits.slice(0, baseLen)) !== digits.slice(baseLen)) continue;
    const at = [];
    for (let i = m.index; i < m.index + m[0].length; i++) if (t.charCodeAt(i) >= 48 && t.charCodeAt(i) <= 57) at.push(i);
    out.push({ kind, start: m.index, end: m.index + m[0].length, synthetic: docSynthetic(kind, digits), at, digits });
  }
  let lastEnd = 0;
  for (let at = t.indexOf("@"); at >= 0; at = t.indexOf("@", at + 1)) {
    let s = at;
    while (s > 0 && EMAIL_LOCAL.test(t[s - 1])) s--;
    if (s === at || s < lastEnd) continue;
    EMAIL_DOMAIN.lastIndex = at + 1;
    const d = EMAIL_DOMAIN.exec(t);
    if (!d) continue;
    const end = at + 1 + d[0].length;
    lastEnd = end;
    if (emailExempt(d[0])) continue;
    out.push({ kind: "email", start: s, end, synthetic: false });
  }
  out.sort((a, b) => a.start - b.start || KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
  let line = 1;
  let pos = 0;
  for (const m of out) {
    for (let nl = t.indexOf("\n", pos); nl >= 0 && nl < m.start; nl = t.indexOf("\n", nl + 1)) {
      line++;
      pos = nl + 1;
    }
    m.line = line;
  }
  return out;
}

// Phones (three forms, DDD 11–99 without a final 0, subscriber 9? + 8 digits;
// synthetic ones left out: DDD 11 + 99999/9999, and any DDD with the last 8
// subscriber digits 87654321, 12345678, 23456789 or 0000000x), e-mails
// (technical, reserved and example domains left out), CPFs and CNPJs (right
// verifiers only, synthetic ones left out) of `text`: [{ line, kind }] in
// order of position, kind ∈ phone · email · cpf · cnpj.
export function findPii(text) {
  return piiMatches(text)
    .filter((m) => !m.synthetic)
    .map((m) => ({ line: m.line, kind: m.kind }));
}

// Whether an exception-list entry carries the count it allows: an integer ≥ 1.
export const allowMaxValid = (entry) => Number.isInteger(entry?.max) && entry.max >= 1;

// The exception list at the bundle root: { entries: [{ file, reason, max? }] }
// (`reason` is read from the key of the doc language: L("okf.allowReason"))
// when absent or a JSON array of objects with the two text keys, { entries:
// null } otherwise (`max` is each reader's to judge). Throws when it cannot be
// read.
export function readAllowList(absRoot, label) {
  const abs = join(absRoot, ALLOW_FILE);
  let st;
  try {
    st = lstatSync(abs);
  } catch {
    return { entries: [] };
  }
  if (!st.isFile()) return { entries: null };
  let raw;
  try {
    raw = readFileSync(abs, "utf8");
  } catch {
    throw new Error(`${label}: could not read ${ALLOW_FILE}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { entries: null };
  }
  if (!Array.isArray(parsed)) return { entries: null };
  const key = L("okf.allowReason");
  for (const e of parsed) {
    if (!e || typeof e !== "object" || Array.isArray(e) || typeof e.file !== "string" || typeof e[key] !== "string") return { entries: null };
  }
  return { entries: parsed.map((e) => ({ ...e, reason: e[key] })) };
}

// ------------------------------------------------------------------ description

// Why a description is mechanical (AC-25), in this order: `ellipsis` (ends
// in `…` once the trailing spaces are cut), `placeholder` (`<…>` on one line
// with something inside), `too-long` (more than 200 code points) and
// `provisional` (the text `wf.mjs start` seeds). Pure.
export function descriptionProblems(description) {
  if (typeof description !== "string") return [];
  const out = [];
  if (description.trimEnd().endsWith("…")) out.push("ellipsis");
  if (/<[^<>\r\n]+>/.test(description)) out.push("placeholder");
  if (Array.from(description).length > DESCRIPTION_MAX) out.push("too-long");
  if (description.trim() === PROVISIONAL_DESCRIPTION) out.push("provisional");
  return out;
}

// Whether an index.md is one the script generated (first non-empty line of
// its body is GEN_MARK), reading past a broken block (a merge conflict).
export function isGeneratedIndex(raw) {
  const p = parseFrontmatter(raw);
  let body = raw;
  if (p.data) body = p.body;
  else if (p.error) {
    const lines = raw.split("\n");
    const end = lines[0] === "---" ? lines.indexOf("---", 1) : -1;
    if (end > 0) body = lines.slice(end + 1).join("\n");
  }
  return body.split("\n").find((l) => l.trim() !== "") === GEN_MARK;
}

// ------------------------------------------------------------------ the base

// The text of a doc as "changed in the item" compares it: without the
// `timestamp:` line of the leading frontmatter block (and the list items under
// it) and with the target of every internal link (relative or root-absolute)
// blanked — what the script's stamp and link rewrite change.
export function comparableText(text) {
  const t = typeof text === "string" ? text : String(text ?? "");
  let head = "";
  let body = t;
  if (t.startsWith("---\n")) {
    const lines = t.split("\n");
    const end = lines.indexOf("---", 1);
    if (end > 0) {
      const kept = [];
      for (let i = 1; i < end; i++) {
        if (/^timestamp:/.test(lines[i])) {
          while (i + 1 < end && /^ {2}-(?: |$)/.test(lines[i + 1])) i++;
          continue;
        }
        kept.push(lines[i]);
      }
      head = `---\n${kept.join("\n")}\n---\n`;
      body = lines.slice(end + 1).join("\n");
    }
  }
  const spans = [];
  for (const L of findLinks(body)) {
    const kind = hrefKind(L.href);
    if (kind === "relative" || kind === "absolute") spans.push([L.destStart, L.destEnd]);
  }
  spans.sort((a, b) => a[0] - b[0]);
  let out = "";
  let pos = 0;
  for (const [s, e] of spans) {
    if (s < pos) continue;
    out += body.slice(pos, s);
    pos = e;
  }
  return head + out + body.slice(pos);
}

const GIT_OPTS = ["--no-optional-locks", "-c", "core.quotepath=off", "-c", "log.showSignature=false", "-c", "diff.relative=false"];

function gitIn(cwd, args, input) {
  const r = spawnSync("git", [...GIT_OPTS, ...args], { cwd, input, maxBuffer: 1 << 30, ...(input === undefined ? { encoding: "utf8" } : {}) });
  return r.error || r.status !== 0 ? null : r.stdout;
}

// The blobs of `names` (repository paths) at commit `sha`, by `git cat-file
// --batch`: name → Buffer (missing names are absent).
function baseBlobs(cwd, sha, names) {
  const out = new Map();
  const asked = names.filter((n) => !n.includes("\n"));
  if (!asked.length) return out;
  const buf = gitIn(cwd, ["cat-file", "--batch"], asked.map((n) => `${sha}:${n}\n`).join(""));
  if (!buf) return out;
  let pos = 0;
  for (const name of asked) {
    const nl = buf.indexOf(0x0a, pos);
    if (nl < 0) break;
    const header = buf.subarray(pos, nl).toString("utf8").split(" ");
    pos = nl + 1;
    if (header.length !== 3) continue;
    const size = Number(header[2]);
    out.set(name, buf.subarray(pos, pos + size));
    pos += size + 1;
  }
  return out;
}

// The base of the item for the bundle at `absRoot`: `git merge-base HEAD
// refs/heads/<base>` (the local ref only), its committer date and what
// changed since it (see changedSinceBase). { error: "<why>" } without git,
// the ref or a merge base. `inBase(rel)` tells whether a bundle path exists
// at the base (read once, on first call).
export function baseChanges(absRoot, base) {
  const abs = resolve(String(absRoot));
  if (typeof base !== "string" || base === "") return { error: "no base branch given" };
  const probe = gitIn(abs, ["rev-parse", "--show-toplevel", "--show-prefix"]);
  if (probe === null) return { error: "the root is not in a git repository" };
  const prefix = probe.split("\n")[1] ?? "";
  const ref = `refs/heads/${base}`;
  if (gitIn(abs, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]) === null) return { error: `the local branch ${base} does not exist` };
  const sha = (gitIn(abs, ["merge-base", "HEAD", ref]) ?? "").trim();
  if (!/^[0-9a-f]{40,64}$/.test(sha)) return { error: `HEAD and ${base} have no merge-base` };
  const instant = Date.parse((gitIn(abs, ["show", "-s", "--format=%cI", sha]) ?? "").trim());
  if (!Number.isFinite(instant)) return { error: `no date for the base commit of ${base}` };

  const under = (name) => (name.startsWith(prefix) ? name.slice(prefix.length) : null);
  // A path of the bundle: under the root, no dot segment, a regular file of
  // the working tree (a symbolic link, a folder or a submodule is not).
  const bundleFile = (rel) => {
    if (rel === null || rel === "" || rel.split("/").some((s) => s.startsWith("."))) return false;
    try {
      return lstatSync(join(abs, rel)).isFile();
    } catch {
      return false;
    }
  };
  const paths = new Set();
  const modified = [];
  const diff = gitIn(abs, ["diff", "--no-renames", "--no-ext-diff", "--name-status", "-z", sha, "--", "."]);
  if (diff === null) return { error: "git diff failed" };
  const parts = diff.split("\0");
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const status = parts[i];
    const rel = under(parts[i + 1]);
    if (status === "D" || !bundleFile(rel)) continue;
    if (status === "A") paths.add(rel);
    else modified.push(rel);
  }
  const others = gitIn(abs, ["ls-files", "--others", "--exclude-standard", "-z", "--full-name", "--", "."]);
  if (others === null) return { error: "git ls-files failed" };
  for (const name of others.split("\0")) {
    const rel = under(name);
    if (name && bundleFile(rel)) paths.add(rel);
  }
  const blobs = baseBlobs(abs, sha, modified.map((rel) => prefix + rel));
  for (const rel of modified) {
    const before = blobs.get(prefix + rel);
    let now;
    try {
      now = readFileSync(join(abs, rel));
    } catch {
      continue;
    }
    if (before === undefined) paths.add(rel);
    else if (rel.endsWith(".md") ? comparableText(before.toString("utf8")) !== comparableText(now.toString("utf8")) : !before.equals(now)) paths.add(rel);
  }

  let inBaseSet = null;
  const inBase = (rel) => {
    if (inBaseSet === null) {
      inBaseSet = new Set();
      for (const name of (gitIn(abs, ["ls-tree", "-r", "-z", "--full-name", "--name-only", sha, "--", "."]) ?? "").split("\0")) {
        const r = under(name);
        if (r) inBaseSet.add(r);
      }
    }
    return inBaseSet.has(rel);
  };
  return { paths, instant, inBase };
}

// What changed in the item under the bundle root `absRoot` since `git
// merge-base HEAD <base>` (the local ref): { paths: Set of bundle-relative
// paths, instant: committer date of the base in ms }, or null without git,
// the ref or a merge base. A path counts when it exists in the working tree
// and is new (untracked and not ignored, or added — renames are not followed)
// or its text differs from the base once the frontmatter `timestamp:` line and
// the internal link targets are set aside. A deleted path never counts.
export function changedSinceBase(absRoot, base) {
  const b = baseChanges(absRoot, base);
  return b.error ? null : { paths: b.paths, instant: b.instant };
}

// ------------------------------------------------------------------ validator

const FIELDS = ["type", "title", "description", "timestamp"];
const blank = (v) => v === undefined || (typeof v === "string" && v.trim() === "");

function fieldErrors(rel, data, push) {
  for (const f of FIELDS) {
    const v = data[f];
    if (blank(v) || (f !== "type" && f !== "timestamp" && typeof v !== "string")) push(rel, "field-missing", f);
  }
  const type = data.type;
  if (!blank(type)) {
    if (typeof type !== "string" || !OKF_TYPES.includes(type)) push(rel, "type-unknown", "type");
    if (baseOf(rel) === "index.md" && type !== "Index") push(rel, "index-type", "type");
    if (rel === "log.md" && type !== "Guide") push(rel, "log-type", "type");
  }
  if (!blank(data.timestamp) && timestampInstant(data.timestamp) === null) push(rel, "timestamp-invalid", "timestamp");
  if (Object.hasOwn(data, "tags")) {
    const tags = data.tags;
    if (!Array.isArray(tags) || tags.some((x) => x.trim() === "")) push(rel, "tags-invalid", "tags");
  }
  if (Object.hasOwn(data, "resource")) {
    if (typeof data.resource !== "string" || data.resource.trim() === "") push(rel, "resource-invalid", "resource");
  }
}

// Validates the OKF bundle at `root` (read only). `mode`: "full" runs every
// rule, "structure" leaves out FINISH_ONLY_RULES. `base`: the local branch
// whose merge base with HEAD tells what changed in the item (for
// description-mechanical; no base → the rule does not apply). Throws for a
// missing root, a root that is a file or a symbolic link, an unreadable file
// and an unknown mode.
export function checkBundle(root, opts = {}) {
  if (typeof root !== "string" || root === "") throw new Error("okf-check: root not given");
  // Default base: the one of the item that owns the bundle (a /hotfix may have recorded `main`).
  const { base = treeBase(findProjectRoot(resolve(root))), mode = "full" } = opts ?? {};
  if (mode !== "full" && mode !== "structure") throw new Error("okf-check: invalid mode (full | structure)");
  const structure = mode === "structure";
  const abs = resolve(root);
  assertRoot(abs, "okf-check");
  const { files, dirs } = walkBundle(abs);
  const fileSet = new Set(files);
  const dirSet = new Set(dirs);
  const converted = files.filter(isConvertedPath);
  const needs = foldersNeedingIndex(converted);
  const errors = [];
  const push = (file, rule, detail) => {
    if (!(structure && FINISH_ONLY.has(rule))) errors.push({ file, rule, detail });
  };
  const folderLabel = (dir) => `${dir}/`;
  // What changed in the item (full mode only: the rule that reads it is
  // finish-only).
  const changed = structure ? null : changedSinceBase(abs, base);

  // The exception list. An entry protects its doc up to `max` occurrences; an
  // invalid one (unknown or unconverted file, empty reason, repeated, `max`
  // missing or not an integer ≥ 1) protects nothing. A doc with fewer
  // occurrences than `max` makes its entry stale (the list only shrinks).
  const allow = readAllowList(abs, "okf-check");
  const allowed = new Map();
  const allowInvalid = new Set();
  if (allow.entries === null) push(ALLOW_FILE, "pii-allow-invalid", "json");
  else {
    const seen = new Set();
    for (const e of allow.entries) {
      const bad = !fileSet.has(e.file) || !isConvertedPath(e.file) || e.reason.trim() === "" || seen.has(e.file) || !allowMaxValid(e);
      seen.add(e.file);
      if (bad) allowInvalid.add(e.file);
      else allowed.set(e.file, e.max);
    }
  }

  // Folders: the index exists, no legacy name next to it.
  const byDir = new Map();
  for (const rel of files) {
    const d = folderOf(rel);
    if (!byDir.has(d)) byDir.set(d, []);
    byDir.get(d).push(rel);
  }
  for (const dir of needs) {
    if (!fileSet.has(dir ? `${dir}/index.md` : "index.md")) push(folderLabel(dir), "index-missing", "");
    for (const rel of byDir.get(dir) ?? []) if (isLegacyIndexName(baseOf(rel))) push(rel, "index-legacy", "");
  }
  const subfolders = new Map();
  for (const dir of needs) {
    if (dir === "") continue;
    const parent = folderOf(dir);
    if (!subfolders.has(parent)) subfolders.set(parent, []);
    subfolders.get(parent).push(dir);
  }

  // Resolves a link target to the bundle path it names (dir → dir/index.md).
  const target = (fromDir, href) => {
    const kind = hrefKind(href);
    if (kind !== "relative" && kind !== "absolute") return null;
    const { path } = splitHref(href);
    const decoded = decodePath(kind === "absolute" ? path.slice(1) : path);
    if (decoded === null) return null;
    const joined = kind === "absolute" ? posix.normalize(decoded || ".") : posix.normalize(posix.join(fromDir || ".", decoded || "."));
    const p = inside(joined.endsWith("/") ? joined.slice(0, -1) : joined);
    if (p === null) return null;
    if (dirSet.has(p) || joined.endsWith("/")) return p ? `${p}/index.md` : "index.md";
    return p;
  };

  for (const rel of converted) {
    let bytes;
    try {
      bytes = readFileSync(join(abs, rel));
    } catch {
      throw new Error(`okf-check: could not read ${rel}`);
    }
    // Bytes that are not UTF-8 make the file invalid like a BOM or a `\r`:
    // the first bad line is reported, the rest is read as decoded.
    const { text, error: badBytes } = decodeUtf8(bytes);
    const fm = parseFrontmatter(text);
    const invalidAt = earliestLine(badBytes, fm.error);
    if (invalidAt) push(rel, "frontmatter-invalid", invalidAt);
    else if (!fm.data) push(rel, "frontmatter-missing", "");
    else fieldErrors(rel, fm.data, push);

    const body = fm.data ? fm.body : text;
    // The detail of a link rule: the target as written, or `line <n>` (the
    // line of the file, frontmatter included) when the target holds personal
    // data — never the text of the doc.
    const linkDetail = (link) => {
      if (!findPii(link.href).length) return link.href;
      const before = fm.data ? text.split("\n").indexOf("---", 1) + 1 : 0;
      return `line ${before + lineOfOffset(body, link.destStart)}`;
    };
    const dir = folderOf(rel);
    const linked = new Set();
    for (const link of findLinks(body)) {
      const kind = hrefKind(link.href);
      if (kind === "relative") push(rel, "link-relative", linkDetail(link));
      else if (kind === "absolute" && !link.href.startsWith("/_blob/")) {
        const { path } = splitHref(link.href);
        const decoded = decodePath(path.slice(1));
        const p = decoded === null || decoded === "" || decoded.endsWith("/") ? null : inside(posix.normalize(decoded));
        if (p === null || !fileSet.has(p)) push(rel, "link-broken", linkDetail(link));
      }
      if (structure) continue;
      const t = target(dir, link.href);
      if (t !== null) linked.add(t);
    }

    if (!structure && baseOf(rel) === "index.md") {
      const required = (byDir.get(dir) ?? []).filter((x) => x !== rel && isConvertedPath(x));
      for (const sub of subfolders.get(dir) ?? []) required.push(`${sub}/index.md`);
      if (dir === "" && !required.includes("log.md")) required.push("log.md");
      for (const r of required) if (!linked.has(r)) push(rel, "index-incomplete", r);
    }

    // A doc changed in the item carries a description written by hand; the
    // generated indexes and the root log.md are the script's.
    if (changed && changed.paths.has(rel) && fm.data && !invalidAt && rel !== "log.md" && !(baseOf(rel) === "index.md" && isGeneratedIndex(text))) {
      if (descriptionProblems(fm.data.description).length) push(rel, "description-mechanical", "description");
    }

    const hits = findPii(text);
    if (!allowed.has(rel)) {
      const lines = new Set(hits.map((m) => m.line));
      for (const n of lines) push(rel, "pii-suspect", `line ${n}`);
    } else {
      const max = allowed.get(rel);
      if (hits.length > max) push(rel, "pii-suspect", `line ${hits[max].line}`);
      else if (hits.length < max) allowInvalid.add(rel);
    }
  }
  for (const file of allowInvalid) push(ALLOW_FILE, "pii-allow-invalid", file);

  errors.sort((a, b) => byteCompare(a.file, b.file) || byteCompare(a.rule, b.rule) || byteCompare(a.detail, b.detail));
  return { ok: errors.length === 0, errors };
}

// ------------------------------------------------------------------ OKF state

// Whether `<repo>/docs/index.md` is a file: the repository has a bundle.
function hasBundle(repo) {
  if (!okfEnabled(repo)) return false;
  try {
    return statSync(join(repo, "docs", "index.md")).isFile();
  } catch {
    return false;
  }
}

// One of the two scripts of the repository at `repo`, run with this node:
// { code: exit code or "signal", json: the parsed stdout or null }.
function runScript(repo, args) {
  try {
    const r = spawnSync(process.execPath, args, { cwd: repo, encoding: "utf8", maxBuffer: 1 << 28 });
    const code = r.status === null ? "signal" : r.status;
    let json = null;
    try {
      json = JSON.parse(r.stdout);
    } catch {
      json = null;
    }
    return { code, json };
  } catch {
    return { code: "signal", json: null };
  }
}

const isText = (v) => typeof v === "string";

// The OKF state of the repository at `repoRoot` (sync, never throws):
//   mode "structure" — `node .claude/hooks/okf-check.mjs --root docs --structure`;
//   mode "full"      — `okf-check --root docs` and
//                      `node scripts/okf-migrate.mjs --root docs --check --stamp`.
// Without docs/index.md: { skipped: "docs/index.md missing", ok: true,
// problems: [] }. Else { skipped: null, ok, problems }: each validator error
// as `<file> <rule>[ <detail>]`, then (full) each file the script would write
// as `<file> to regenerate` in byte order, then `okf-check exit <n>` /
// `okf-migrate exit <n>` for a run that exits 2, dies (n = signal) or prints
// no readable JSON. ok = no problem.
export function okfStatus(repoRoot, opts = {}) {
  const { mode = "full" } = opts ?? {};
  try {
    const repo = resolve(String(repoRoot));
    if (!hasBundle(repo)) return { skipped: "docs/index.md missing", ok: true, problems: [] };
    const problems = [];
    const failures = [];
    const check = runScript(repo, [engineScript(repo, "okf-check"), "--root", "docs", ...(mode === "structure" ? ["--structure"] : [])]);
    const errors = check.json?.errors;
    if ((check.code === 0 || check.code === 1) && Array.isArray(errors) && errors.every((e) => e && isText(e.file) && isText(e.rule) && (e.detail === undefined || isText(e.detail)))) {
      for (const e of errors) problems.push(`${e.file} ${e.rule}${e.detail ? ` ${e.detail}` : ""}`);
    } else failures.push(`okf-check exit ${check.code}`);
    if (mode !== "structure") {
      const migrate = runScript(repo, [okfMigrateScript(repo), "--root", "docs", "--check", "--stamp"]);
      const files = migrate.json?.files;
      if ((migrate.code === 0 || migrate.code === 1) && Array.isArray(files) && files.every(isText)) {
        for (const f of [...files].sort(byteCompare)) problems.push(`${f} to regenerate`);
      } else failures.push(`okf-migrate exit ${migrate.code}`);
    }
    problems.push(...failures);
    return { skipped: null, ok: problems.length === 0, problems };
  } catch {
    return { skipped: null, ok: false, problems: ["okf-check exit signal"] };
  }
}

// ------------------------------------------------------------------ CLI

const USAGE = "usage: okf-check.mjs [--root <dir>] [--structure]";

function parseArgs(argv) {
  let root = null;
  let structure = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--structure") structure = true;
    else if (a === "--root") {
      const v = argv[i + 1];
      if (root !== null || v === undefined || v.startsWith("--")) return null;
      root = v;
      i++;
    } else return null;
  }
  return { root, structure };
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
    const root = args.root ?? defaultRoot("okf-check");
    res = checkBundle(root, { mode: args.structure ? "structure" : "full" });
  } catch (e) {
    process.stderr.write(`${errorLine(e, "okf-check")}\n`);
    process.exitCode = 2;
    return;
  }
  process.stdout.write(`${JSON.stringify({ ok: res.ok, errors: res.errors })}\n`);
  process.exitCode = res.ok ? 0 : 1;
}

import { runAsMain } from './run-as-main.mjs';
const mainArgv1 = process.argv[1];
const mainUrl = import.meta.url;
if (runAsMain(mainArgv1, mainUrl)) {
  try {
    main();
  } catch {
    process.stderr.write("okf-check: internal error\n");
    process.exitCode = 2;
  }
}
