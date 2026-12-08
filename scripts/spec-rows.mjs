#!/usr/bin/env node
// Example tables of a spec (feature pipeline-examples-autonomy). The user
// approves rows, not prose: each AC of `## Specifications` carries a markdown
// table whose first column is `ex`, and the approved rows become the data the
// item's tests run over (`spec-rows/<slug>.json`, read by `spec-rows/load.cjs`).
//
//   node .claude/hooks/spec-rows.mjs gen       → writes spec-rows/<slug>.json
//   node .claude/hooks/spec-rows.mjs check     → { ok, problems }: file × doc
//   node .claude/hooks/spec-rows.mjs runners   → { ok, problems }: tests × tables
//                                                (JS `specRows(`; in `*_test.go`, Go `specrows.Rows(`)
//
// Slug and doc come from the active item of the cwd tree. Each command prints
// one JSON line; a refusal exits 1 with the reason on stderr and writes nothing.

import { cli as gcli, cliShort as gcliShort } from "./plugin-root.mjs";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { findRoot, isPlaceholder, readState } from "./state.mjs";
import { itemTestFiles, specAcIds } from "./red-check.mjs";
import { exitAfterFlush } from "./exit-after-flush.mjs";
import { L } from "./locale.mjs";

// ------------------------------------------------------------------ sections

// CRLF and trailing whitespace never count — neither for finding a title nor
// for the fingerprint.
const cleanLines = (doc) =>
  String(doc ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.trimEnd());

// An HTML comment is not spec: it is blanked, keeping its line breaks so the
// lines around it stay where they were. A `<!--` quoted in a code span is
// prose about comments and opens nothing.
const withoutComments = (doc) =>
  String(doc ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/`[^`\n]*`|<!--[\s\S]*?-->/g, (m) => (m.startsWith("`") ? m : m.replace(/[^\n]/g, "")));

// Lines under `## <title>` up to the next `## ` (a `###` stays inside), or
// null when the section is absent. `docSection` stops at the first `###`,
// which hides every AC written under a sub-title.
export function sectionLines(doc, title) {
  const lines = cleanLines(doc);
  const start = lines.indexOf(`## ${title}`);
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^## /.test(l));
  return end === -1 ? rest : rest.slice(0, end);
}

// ------------------------------------------------ what the approved spec shows

// Fix a1-a2-follow-ups (AC-3). Code fences as markdown reads them at the top
// level: a fence opens with its marker and closes only as markdown closes it
// (the same character, at least as long, nothing after). A backtick marker
// whose info string holds a backtick opens nothing. Indentation is not judged
// here: a marker after leading whitespace is INDENTED_FENCE's.
const FENCE_OPEN = /^[ \t]*(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^[ \t]*(`{3,}|~{3,})[ \t]*$/;

// Gate round 2: a fence marker after leading whitespace. In a list item it
// belongs to the item and its fence ends with the item, so a later column-0
// marker OPENS a fence; at 4 spaces it is indented code or paragraph text, and
// the next marker opens a fence too. Which one it is depends on the container
// markdown is in, which the reader does not track: no line can be taken as
// shown (fail closed).
const INDENTED_FENCE = /^[ \t]+(?:`{3,}|~{3,})/;

// The fence open after `line`, given the one open before it (null: none).
function fenceAfter(fence, line) {
  if (fence) {
    const c = FENCE_CLOSE.exec(line);
    return c && c[1][0] === fence[0] && c[1].length >= fence.length ? null : fence;
  }
  const f = FENCE_OPEN.exec(line);
  return f && !(f[1][0] === "`" && f[2].includes("`")) ? f[1] : null;
}

// Gate round 2: raw HTML the reader does not model — a tag, a processing
// instruction or a declaration (`<div hidden>`, `</div>`, `<script>`, `<?x`,
// `<!DOCTYPE`, `<![CDATA[`), anything but a comment or an autolink
// (`<https://…>`). The browser may hide what follows it (a hidden element, the
// body of a script or style, a fence markdown left inside an HTML block) in
// ways only a full render tells. HTML_START: such HTML starting a line (up to
// 3 spaces before it), where markdown passes the line through as an HTML block.
const RAW_TAG = /<(?:\?|![A-Za-z[]|\/?[A-Za-z][A-Za-z0-9-]*(?:[\s/>]|$))/;
const HTML_START = new RegExp(`^ {0,3}${RAW_TAG.source}`);
const COMMENT_START = /^ {0,3}<!--/;

// Which `lines` belong to a comment block, as markdown ends one: from a line
// that starts with `<!--` (up to 3 spaces before it) to the first line that
// holds `-->`, wherever it sits on that line (`<!-->` on the first line ends
// it there). Markdown passes these lines through as raw HTML.
function commentBlockLines(lines) {
  const block = lines.map(() => false);
  for (let i = 0; i < lines.length; i++) {
    if (!COMMENT_START.test(lines[i])) continue;
    let j = i;
    while (j < lines.length && !lines[j].includes("-->")) j++;
    for (let k = i; k <= j && k < lines.length; k++) block[k] = true;
    i = j;
  }
  return block;
}

// `lines` with every HTML comment that opens AND closes inside them blanked —
// each character but the line break turned into a space, so no column moves
// and text after a comment never starts a line. `open`: a `<!--` is left with
// no `-->` after it; `stray`: a `-->` with no `<!--` before it. A marker in a
// code span is prose about comments and counts as neither — but not on a line
// of a comment block, which is raw HTML: there a backtick opens no code span
// (gate round 2). `unsure`: what the rest of a comment block's last line —
// after its `-->`, raw HTML too — does in the browser cannot be told from here:
// - it holds a raw tag (RAW_TAG);
// - it opens a comment closed on a line that is not a comment block's: a
//   `-->` in markdown text is printed as `--&gt;` and closes nothing, so the
//   browser keeps hiding past the point the pairing stops. A block's own
//   comment ends on the block's last line, as the block ends at its first
//   `-->` (all but `<!-->`, which then leaves the doc unsure too).
function blankComments(lines) {
  const block = commentBlockLines(lines);
  const text = lines.join("\n");
  const scan = lines.map((l, i) => (block[i] ? l.replace(/`/g, " ") : l)).join("\n");
  const starts = [];
  let offset = 0;
  for (const l of lines) {
    starts.push(offset);
    offset += l.length + 1;
  }
  const lineAt = (at) => starts.findLastIndex((s) => s <= at);
  let open = false;
  let stray = false;
  let unsure = false;
  let out = "";
  let done = 0;
  for (const m of scan.matchAll(/`[^`\n]*`|<!--[\s\S]*?-->|<!--|-->/g)) {
    if (m[0] === "<!--") open = true;
    else if (m[0] === "-->") stray = true;
    else if (!m[0].startsWith("`")) {
      if (block[lineAt(m.index)] && !block[lineAt(m.index + m[0].length - 1)]) unsure = true;
      out += text.slice(done, m.index) + m[0].replace(/[^\n]/g, " ");
      done = m.index + m[0].length;
    }
  }
  const blanked = (out + text.slice(done)).split("\n");
  if (blanked.some((l, i) => block[i] && RAW_TAG.test(l))) unsure = true;
  return { lines: blanked, open, stray, unsure };
}

// What a page shows of `lines` read from a fresh start (no fence and no
// comment open above them): each line with its comments blanked, and every
// line that is code — a fence line or one between fences — blank. The fences
// are read twice, kept apart: as written and with the comments blanked. A
// marker inside a comment opens no fence and a `<!--` inside code opens no
// comment, and which one a line is takes a full markdown parse to tell — so a
// line either reading puts in code is code (fail closed). `fenced`: a fence is
// still open, in either reading, after the last line. `unsure` (gate round 2):
// a line the reader cannot place — an indented fence marker, raw HTML that is
// not code in some reading, or what blankComments cannot tell.
function shownLines(lines) {
  const bare = blankComments(lines);
  let raw = null;
  let blank = null;
  let unsure = bare.unsure;
  const shown = bare.lines.map((line, i) => {
    const before = raw || blank;
    if (INDENTED_FENCE.test(lines[i])) unsure = true;
    if ((!raw && HTML_START.test(lines[i])) || (!blank && HTML_START.test(line))) unsure = true;
    raw = fenceAfter(raw, lines[i]);
    blank = fenceAfter(blank, line);
    return before || raw || blank ? "" : line;
  });
  return { lines: shown, fenced: Boolean(raw || blank), open: bare.open, stray: bare.stray, unsure };
}

// Fix a1-a2-follow-ups (AC-3, gate round 1): what the approved spec shows of
// `## Rules`, read from the fingerprinted text: the lines are the very ones
// `rowsFingerprint` hashes, through `shownLines`. Nothing above
// `## Specifications` is read: it is not fingerprinted. null — no line can be
// taken as shown — when:
// - either section is absent;
// - `## Specifications` does not end at the `## Rules` title (the template
//   order): what sits between is not fingerprinted and may hold the title in
//   code or in a comment;
// - `## Specifications` leaves a fence or a comment open at the title: the
//   title is code or hidden, and the section's bounds start inside it;
// - a comment marker of `## Rules` is left unpaired: where a renderer stops
//   hiding would depend on text outside the fingerprint;
// - either section holds a line the reader cannot place (`shownLines`
//   `unsure`, gate round 2): an indented fence marker or raw HTML.
// The bounds check reads one thing the fingerprint does not hold — whether
// anything sits between the two sections — so deleting such text after the
// approval can turn null into lines (gate round 2): `removedBySpec`
// (state.mjs) honours only a removal also read when the approval entered the
// state.
export function visibleRegrasLines(doc) {
  const own = sectionLines(doc, L("heading.rules"));
  const spec = sectionLines(doc, L("heading.specs"));
  if (own === null || spec === null) return null;
  const lines = cleanLines(doc);
  if (lines.indexOf(`## ${L("heading.specs")}`) + 1 + spec.length !== lines.indexOf(`## ${L("heading.rules")}`)) return null;
  const above = shownLines(spec);
  if (above.fenced || above.open) return null;
  const shown = shownLines(own);
  if (above.unsure || shown.unsure) return null;
  return shown.open || shown.stray ? null : shown.lines;
}

// A ticked checkbox is the same spec; blank lines around the section are not
// content. Nothing else is forgiven: row order, inner spacing and unicode form
// all count.
function normalised(doc, title) {
  const lines = (sectionLines(doc, title) ?? []).map((l) => l.replace(/^(\s*[-*]\s+)\[[xX]\]/, "$1[ ]"));
  while (lines.length && !lines[0]) lines.shift();
  while (lines.length && !lines.at(-1)) lines.pop();
  return lines.join("\n");
}

const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

export function rowsFingerprint(doc) {
  const specs = L("heading.specs");
  const rules = L("heading.rules");
  return sha256(`## ${specs}\n${normalised(doc, specs)}\n## ${rules}\n${normalised(doc, rules)}\n`);
}

export function interfaceFingerprint(doc) {
  const title = L("heading.interface");
  return sha256(`## ${title}\n${normalised(doc, title)}\n`);
}

// -------------------------------------------------------------------- tables

const AC_LINE = /^\s*[-*]\s+(?:\[[ xX]\]\s+)?\*\*(AC-\d+)\*\*/;
// The alphabet of an `ex` id — the same one a `## Contested rows` bullet is
// matched with (`AC-n.<ex>`), so every row that exists can be contested.
const EX_ID = "[A-Za-z0-9_-]+";
const EX_RE = new RegExp(`^${EX_ID}$`);
const isTableLine = (l) => l.trimStart().startsWith("|");
const isSeparator = (cells) => cells.length > 0 && cells.every((c) => /^:?-+:?$/.test(c));

// Cells of one table line: trimmed, `\|` read as a plain `|`.
function cells(line) {
  const parts = line.trim().replace(/^\|/, "").split(/(?<!\\)\|/);
  if (parts.length > 1 && parts.at(-1) === "") parts.pop();
  return parts.map((c) => c.trim().replace(/\\\|/g, "|"));
}

// The first table of `block` whose first header cell is exactly `ex`.
function exampleTable(block) {
  for (let i = 0; i < block.length; i++) {
    if (!isTableLine(block[i])) continue;
    let end = i;
    while (end < block.length && isTableLine(block[end])) end++;
    const [header, ...body] = block.slice(i, end).map(cells);
    if (header[0] === "ex") {
      return { header, body: body.length && isSeparator(body[0]) ? body.slice(1) : body };
    }
    i = end;
  }
  return null;
}

// Value of `**No table:**` in the AC's own text: undefined without the
// marker, else the reason up to the next ` · **Label:**`.
// A marker quoted in a code span is prose about the marker, not the label:
// code spans are blanked (same length) to find it, the reason is read from
// the text as written.
const NO_TABLE = `**${L("label.noTable")}:**`;
function noTableReason(text) {
  const at = text.replace(/`[^`\n]*`/g, (span) => " ".repeat(span.length)).indexOf(NO_TABLE);
  if (at === -1) return undefined;
  const line = text.slice(at + NO_TABLE.length).split("\n")[0];
  return line.split(/\s·\s+\*\*/)[0].trim();
}

// Every AC line of `## Specifications`, in doc order, with what sits under it
// (up to the next AC line or title). Commented-out text is not read.
function specAcs(doc) {
  const lines = sectionLines(withoutComments(doc), L("heading.specs")) ?? [];
  const acs = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(AC_LINE);
    if (!m) continue;
    let end = i + 1;
    while (end < lines.length && !AC_LINE.test(lines[end]) && !/^#{1,6}\s/.test(lines[end])) end++;
    const block = lines.slice(i + 1, end);
    const proseEnd = block.findIndex((l) => !l || isTableLine(l));
    const text = [lines[i], ...(proseEnd === -1 ? block : block.slice(0, proseEnd))].join("\n");
    acs.push({ ac: m[1], table: exampleTable(block), noTable: noTableReason(text) });
  }
  return acs;
}

const rowOf = (header, body) => Object.fromEntries(header.map((name, i) => [name, body[i] ?? ""]));

export function parseExamples(doc) {
  return specAcs(doc)
    .filter((a) => a.table)
    .map(({ ac, table }) => ({
      ac,
      columns: table.header.slice(1),
      rows: table.body.map((b) => rowOf(table.header, b)),
    }));
}

function tableProblems({ header, body }) {
  const found = [];
  if (header.some((name, i) => header.indexOf(name) !== i)) found.push("duplicate-column");
  if (!header.slice(1).some((c) => c.startsWith(L("column.expected")))) found.push("no-expected");
  if (!body.length) found.push("empty-table");
  if (body.some((b) => b.length !== header.length)) found.push("cells");
  const ids = body.map((b) => b[0] ?? "");
  if (ids.some((id) => !id)) found.push("empty-ex");
  if (ids.some((id) => id && !EX_RE.test(id))) found.push("invalid-ex");
  if (ids.some((id, i) => id && ids.indexOf(id) !== i)) found.push("duplicate-ex");
  return found;
}

// Every `AC-…` id the doc shows that the example reader does not take as an
// AC line: what `red-check.mjs` would demand a test for (`specAcIds`: any
// `AC-n` of the section, or of the whole doc when the section is missing),
// plus ids the reader's own section cites in a form neither matches (`AC-2b`).
// An AC written as a numbered item, with a title inside the bold, without the
// bold, or under another title is refused — never silently left unchecked.
function unrecognisedAcs(doc, known) {
  const visible = withoutComments(doc);
  const cited = (sectionLines(visible, L("heading.specs")) ?? []).join("\n").match(/\bAC-\d+\w*/g) ?? [];
  const seen = [...specAcIds(visible).filter((id) => id.startsWith("AC-")), ...cited];
  return [...new Set(seen)].filter((id) => !known.has(id));
}

export function checkExamples(doc) {
  const acs = specAcs(doc);
  const ids = acs.map((a) => a.ac);
  const problems = [];
  if (!acs.length) problems.push({ ac: L("heading.specs"), problem: "no-acs" });
  for (const ac of new Set(ids.filter((id, i) => ids.indexOf(id) !== i))) problems.push({ ac, problem: "duplicate-ac" });
  for (const ac of unrecognisedAcs(doc, new Set(ids))) problems.push({ ac, problem: "unrecognized-ac" });
  for (const { ac, table, noTable } of acs) {
    if (table) problems.push(...tableProblems(table).map((problem) => ({ ac, problem })));
    else if (noTable === undefined) problems.push({ ac, problem: "no-table" });
    else if (isPlaceholder(noTable)) problems.push({ ac, problem: "empty-reason" });
  }
  return problems;
}

export function noTableAcs(doc) {
  return specAcs(doc)
    .filter((a) => !a.table && a.noTable !== undefined && !isPlaceholder(a.noTable))
    .map((a) => a.ac);
}

// Bullets of `## Contested rows`: - `AC-n.x` — reason. The template's own
// example (a placeholder reason, or inside a comment) is not a contested row.
const CONTESTED = new RegExp(`^\\s*[-*]\\s+\`(AC-\\d+)\\.(${EX_ID})\`\\s+[—–-]\\s+(.*)$`);
const contestedLines = (doc) => sectionLines(withoutComments(doc), L("heading.contestedRows")) ?? [];

export function contestedRows(doc) {
  const out = [];
  for (const line of contestedLines(doc)) {
    const m = line.match(CONTESTED);
    if (!m || isPlaceholder(m[3])) continue;
    out.push({ row: `${m[1]}.${m[2]}`, ac: m[1], ex: m[2], reason: m[3].trim() });
  }
  return out;
}

// Bullets of `## Contested rows` that name no row: a real bullet that is
// not `` `AC-n.<ex>` — reason ``. Dropping one in silence would leave the
// disputed row running; a placeholder (`_(no entries)_`, `<reason>`) is not one.
function malformedContested(doc) {
  const out = [];
  for (const line of contestedLines(doc)) {
    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    if (!bullet || isPlaceholder(bullet[1]) || CONTESTED.test(line)) continue;
    const loose = bullet[1].match(/^`[^`]*`\s+[—–-]\s+(.*)$/);
    if (loose && isPlaceholder(loose[1])) continue;
    out.push(bullet[1].trim());
  }
  return out;
}

// ---------------------------------------------------------------- rows file

const rowsPath = (slug) => `spec-rows/${slug}.json`;

// Contested rows that point at no row of the doc.
function unknownContested(doc) {
  const known = new Set(parseExamples(doc).flatMap((e) => e.rows.map((r) => `${e.ac}.${r.ex}`)));
  return contestedRows(doc).filter((c) => !known.has(c.row));
}

// What is wrong with `## Contested rows`, as plain sentences.
function contestedProblems(doc) {
  return [
    ...malformedContested(doc).map(
      (b) => `## ${L("heading.contestedRows")} has a bullet that names no row ("${b.slice(0, 80)}") — write it as \`AC-n.<ex>\` — reason`,
    ),
    ...unknownContested(doc).map((c) => `## ${L("heading.contestedRows")} cites ${c.row}, a row that is not in the doc`),
  ];
}

// The exact text of spec-rows/<slug>.json: same doc, same bytes.
export function generateRows(doc, slug) {
  const reasons = new Map(contestedRows(doc).map((c) => [c.row, c.reason]));
  const acs = {};
  for (const { ac, columns, rows } of parseExamples(doc)) {
    acs[ac] = {
      columns,
      rows: rows.map((row) => {
        const reason = reasons.get(`${ac}.${row.ex}`);
        return reason === undefined ? row : { ...row, contested: reason };
      }),
    };
  }
  return JSON.stringify({ slug, fingerprint: rowsFingerprint(doc), acs }, null, 2) + "\n";
}

// The active item's doc text, or null when the tree has no item or no doc.
function itemDoc(root, state) {
  const rel = state?.artifacts?.doc;
  if (!state?.slug || !rel || !existsSync(join(root, rel))) return null;
  return readFileSync(join(root, rel), "utf8");
}

const verdict = (problems) => ({ ok: problems.length === 0, problems });

// Is spec-rows/<slug>.json what `gen` would write from the doc as it is now?
// Problems are plain sentences, each naming `spec-rows`.
export function checkRows(root, state) {
  if (!state) return verdict([]);
  const doc = itemDoc(root, state);
  if (doc === null) return verdict([`spec-rows: the item doc is missing (${state.artifacts?.doc ?? "no doc in the state"})`]);
  const problems = contestedProblems(doc).map((p) => `spec-rows: ${p}`);
  const rel = rowsPath(state.slug);
  const abs = join(root, rel);
  if (!existsSync(abs)) {
    if (parseExamples(doc).length) problems.push(`spec-rows: ${rel} is missing — run \`${gcli("spec-rows")} gen\``);
  } else if (readFileSync(abs, "utf8") !== generateRows(doc, state.slug)) {
    problems.push(`spec-rows: ${rel} differs from what gen writes from the doc — the rows come from the spec, never edit the JSON`);
  }
  return verdict(problems);
}

// ------------------------------------------------------------------ runners

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// `s` as a string literal in any of the three quotes; `group` is the index of
// the capture that holds the opening quote.
const literal = (s, group = 1) => `(['"\`])${escapeRe(s)}\\${group}`;

// Textual on purpose (a declared limit: a commented-out call matches too).
const callsSpecRows = (text, slug, ac) =>
  new RegExp(`\\bspecRows\\(\\s*${literal(slug, 1)}\\s*,\\s*${literal(ac, 2)}\\s*\\)`).test(text);
const citesColumn = (text, column) => new RegExp(literal(column)).test(text);

// Go form (fix gate-go-spec-rows, AC-4): `specrows.Rows(<ident>, "<slug>", "<AC>")`
// in a `*_test.go`, literals in double quotes or backticks, white space and
// line breaks free between the arguments (a trailing comma is Go's). Same
// declared limits as the JS form: it is text, so a call or literal inside a
// comment counts; a package alias or dot-import does not.
const goLiteral = (s, group) => `(["\`])${escapeRe(s)}\\${group}`;
const callsGoRows = (text, slug, ac) =>
  new RegExp(
    `\\bspecrows\\.Rows\\(\\s*[\\p{L}_][\\p{L}\\p{N}_]*\\s*,\\s*${goLiteral(slug, 1)}\\s*,\\s*${goLiteral(ac, 2)}\\s*,?\\s*\\)`,
    "u",
  ).test(text);
const citesGoColumn = (text, column) => new RegExp(goLiteral(column, 1)).test(text);

// A `//go:build` line before `package` whose expression is `specrows` or a
// parenless `&&` conjunction with the plain term `specrows`. `// +build` alone
// does not count: the toolchain of the gate reads `//go:build`.
function hasSpecrowsTag(text) {
  const pkg = /^package[ \t]/m.exec(text);
  const head = pkg ? text.slice(0, pkg.index) : "";
  return [...head.matchAll(/^\/\/go:build[ \t]+(.+?)[ \t]*$/gm)].some(([, expr]) => {
    if (/[()|]/.test(expr)) return false;
    return expr.split("&&").some((term) => term.trim() === "specrows");
  });
}

// The runner call of `f` for this AC, or null. A JS file counts by the JS form
// only, a `*_test.go` by the Go form only.
function runnerCall({ file, text }, slug, ac) {
  if (!file.endsWith(".go")) {
    return callsSpecRows(text, slug, ac)
      ? { file, tagged: true, call: "specRows", cites: (c) => citesColumn(text, c) }
      : null;
  }
  return file.endsWith("_test.go") && callsGoRows(text, slug, ac)
    ? { file, tagged: hasSpecrowsTag(text), call: "specrows.Rows", cites: (c) => citesGoColumn(text, c) }
    : null;
}

// Pure verdict. `files`: `{ file, text }`, `file` repo-relative; `tables`:
// `{ ac, columns }`. Every AC with a table needs, among the files, one that
// calls its runner — `specRows('<slug>', '<AC>')` in JS, `specrows.Rows(t,
// "<slug>", "<AC>")` under `//go:build specrows` in a `*_test.go` — and names
// each `expected*` column as a string. Contested rows do not excuse the
// runner. Each problem starts with its AC and names the repo-relative path.
export function runnerProblemsOf(files, tables, slug) {
  const problems = [];
  for (const { ac, columns } of tables) {
    const callers = files.map((f) => runnerCall(f, slug, ac)).filter(Boolean);
    if (!callers.length) {
      problems.push(`${ac}: no test file of the item calls specRows('${slug}', '${ac}')`);
      continue;
    }
    const expected = columns.filter((c) => c.startsWith(L("column.expected")));
    const missing = (c) => expected.filter((col) => !c.cites(col));
    if (callers.some((c) => c.tagged && !missing(c).length)) continue;
    const best = callers.find((c) => !c.tagged) ?? callers[0];
    problems.push(
      best.tagged
        ? `${ac}: ${best.file} calls ${best.call} but never cites ${missing(best).map((c) => `'${c}'`).join(", ")}`
        : `${ac}: ${best.file} calls specrows.Rows without //go:build specrows`,
    );
  }
  return verdict(problems);
}

// I/O half: reads the item's doc and test files, hands them to the pure one.
export function runnerProblems(root, state) {
  const doc = state ? itemDoc(root, state) : null;
  if (doc === null) return verdict([]);
  const tables = parseExamples(doc);
  if (!tables.length) return verdict([]);
  const files = itemTestFiles(root).map((file) => ({ file, text: readFileSync(join(root, file), "utf8") }));
  return runnerProblemsOf(files, tables, state.slug);
}

// ---------------------------------------------------------------------- CLI

function refuse(message) {
  process.stderr.write(`spec-rows: ${message}\n`);
  return exitAfterFlush(1);
}

// What `gen` wrote, or `{ refused }` with the reason it wrote nothing.
function gen(root, state) {
  const doc = state ? itemDoc(root, state) : null;
  if (doc === null) return { refused: "no active item with a doc in this tree" };
  const contested = contestedProblems(doc);
  if (contested.length) return { refused: contested.join("; ") };
  const rel = rowsPath(state.slug);
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  const tmp = `${abs}.${process.pid}.tmp`;
  writeFileSync(tmp, generateRows(doc, state.slug));
  renameSync(tmp, abs);
  const tables = parseExamples(doc);
  return {
    file: rel,
    acs: tables.length,
    rows: tables.reduce((n, t) => n + t.rows.length, 0),
    contested: contestedRows(doc).length,
  };
}

import { runAsMain } from './run-as-main.mjs';
const mainArgv1 = process.argv[1];
const mainUrl = import.meta.url;
if (runAsMain(mainArgv1, mainUrl)) {
  const root = findRoot(process.cwd());
  const state = readState(root);
  const cmd = process.argv[2];
  if (cmd === "gen") {
    const res = gen(root, state);
    if (res.refused) refuse(res.refused);
    else process.stdout.write(JSON.stringify(res) + "\n");
  } else if (cmd === "check" || cmd === "runners") {
    const res = cmd === "check" ? checkRows(root, state) : runnerProblems(root, state);
    process.stdout.write(JSON.stringify(res) + "\n");
    exitAfterFlush(res.ok ? 0 : 1);
  } else {
    refuse("usage: spec-rows.mjs gen | check | runners");
  }
}
