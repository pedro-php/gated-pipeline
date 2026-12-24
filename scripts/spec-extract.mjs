#!/usr/bin/env node
// Spec extract (feature pipeline-pl-1-33, PL-33 / PL-7). Judges and the test
// writer get the spec — objective, ACs with their example tables, rules,
// Interface — in the order of the doc, and nothing else.
// Item docs grow to tens of KB of round history; a judge that reads it pays for
// it in tokens and inherits the earlier rounds' framing.
//
//   node .claude/hooks/spec-extract.mjs <doc>   → the spec sections, as markdown
//   node .claude/hooks/spec-extract.mjs <doc> --ac AC-1,AC-3 [--rules R-1]
//        → the slice of one run (feature agent-split-token-cut AC-8): the title,
//          the **Goal**, the asked ACs with their tables, the asked `R-n`
//          (none without --rules), the whole Interface, and the sample questions
//          that cite an asked AC or no AC at all.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { exitAfterFlush } from "./exit-after-flush.mjs";
import { L, reEsc } from "./locale.mjs";
import { loadConfig } from "./config.mjs";
import { designSection } from "./design-system.mjs";
import { screensSection } from "./screens.mjs";
import { findRoot, readState } from "./state.mjs";

// `Rules` (pipeline-examples-autonomy AC-6): the test writer pins each `R-n`.
const KEEP = ["heading.specs", "heading.rules", "heading.interface", "heading.sampleQuestions"].map((k) => L(k));

// A heading outside a code fence: { level, title } or null.
function heading(line) {
  const h = line.match(/^(#{1,6})\s+(.*)$/);
  return h ? { level: h[1].length, title: h[2].trim() } : null;
}

// The doc as `{ title, sections }`: every `#` line (the titles), and each `##`
// section with its lines, in doc order. Fenced lines never start a section.
function sectionsOf(doc) {
  const lines = String(doc ?? "").replace(/\r\n?/g, "\n").split("\n");
  const titles = [];
  const sections = [];
  let current = null;
  let fence = false;
  for (const line of lines) {
    const h = !fence && heading(line);
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (h && h.level === 1) {
      titles.push(line);
      current = null;
      continue;
    }
    if (h && h.level === 2) {
      current = { title: h.title, head: line, lines: [] };
      sections.push(current);
      continue;
    }
    if (current) current.lines.push(line);
  }
  return { titles, sections };
}

export function extractSpec(doc, slice = null) {
  if (slice) return extractSlice(doc, slice);
  const lines = String(doc ?? "").split("\n");
  const out = [];
  let keep = false;
  let fence = false;
  for (const line of lines) {
    if (/^```/.test(line)) fence = !fence;
    const h = !fence && line.match(/^(#{1,2})\s+(.*)$/);
    if (h) {
      if (h[1] === "#") {
        out.push(line);
        keep = false;
        continue;
      }
      keep = KEEP.includes(h[2].trim());
    }
    if (keep) out.push(line);
  }
  return out.join("\n").trim() + "\n";
}

// ------------------------------------------------------------------- slices

const AC_LINE = /^\s*[-*]\s+(?:\[[ xX]\]\s+)?\*\*(AC-\d+)\*\*/;
const RULE_LINE = /^\s*[-*]\s+\*\*(R-\d+)\*\*/;
const BULLET = /^[-*]\s+/;

// Items of a section that start at a line `isStart` matches and run over the
// lines that belong to them: blank lines, indented lines (a continuation, a
// table under the bullet), a fence and anything inside it. The first other
// line ends the item. Returns [{ start, lines }] plus the lines before the first.
function items(lines, isStart) {
  const out = [];
  let cur = null;
  let fence = false;
  for (const line of lines) {
    const opens = !fence && isStart(line);
    if (opens) {
      cur = { start: line, lines: [line] };
      out.push(cur);
    } else if (cur && (fence || line.trim() === "" || /^\s/.test(line) || /^(```|~~~)/.test(line))) {
      cur.lines.push(line);
    } else {
      cur = null;
    }
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
  }
  for (const it of out) while (it.lines.length > 1 && it.lines.at(-1).trim() === "") it.lines.pop();
  return out;
}

// The AC ids a spec's `## Specifications` declares, in doc order.
export function sliceAcIds(doc) {
  const spec = sectionsOf(doc).sections.find((s) => s.title === L("heading.specs"));
  return spec ? items(spec.lines, (l) => AC_LINE.test(l)).map((it) => it.start.match(AC_LINE)[1]) : [];
}

// The R-n ids of `## Rules`, in doc order.
export function sliceRuleIds(doc) {
  const rules = sectionsOf(doc).sections.find((s) => s.title === L("heading.rules"));
  return rules ? items(rules.lines, (l) => RULE_LINE.test(l)).map((it) => it.start.match(RULE_LINE)[1]) : [];
}

// The **Goal** paragraph of `## Specifications`: its line and the lines
// up to the next blank one.
function objective(lines) {
  const goal = new RegExp(`^\\s*\\*\\*${reEsc(L("label.goal"))}(?![\\p{L}\\p{N}_])`, "u");
  const at = lines.findIndex((l) => goal.test(l));
  if (at === -1) return [];
  const out = [];
  for (const line of lines.slice(at)) {
    if (line.trim() === "") break;
    out.push(line);
  }
  return out;
}

export function extractSlice(doc, { acs = [], rules = [] } = {}) {
  const { titles, sections } = sectionsOf(doc);
  const wantAcs = new Set(acs);
  const wantRules = new Set(rules);
  const out = [...titles];
  const push = (block) => {
    out.push("", ...block);
  };
  for (const s of sections) {
    if (s.title === L("heading.specs")) {
      push([s.head]);
      const obj = objective(s.lines);
      if (obj.length) push(obj);
      for (const it of items(s.lines, (l) => AC_LINE.test(l)))
        if (wantAcs.has(it.start.match(AC_LINE)[1])) push(it.lines);
    } else if (s.title === L("heading.rules")) {
      push([s.head]);
      const kept = items(s.lines, (l) => RULE_LINE.test(l)).filter((it) => wantRules.has(it.start.match(RULE_LINE)[1]));
      if (kept.length) for (const it of kept) out.push(...it.lines);
      else out.push(`- _(${L("placeholder.noneInRun")})_`);
    } else if (s.title === L("heading.interface")) {
      push([s.head, ...s.lines]);
      while (out.length && out.at(-1).trim() === "") out.pop();
    } else if (s.title === L("heading.sampleQuestions")) {
      push([s.head]);
      for (const it of items(s.lines, (l) => BULLET.test(l))) {
        const cited = [...it.lines.join("\n").matchAll(/\bAC-(\d+)/g)].map((m) => `AC-${m[1]}`);
        if (cited.length === 0 || cited.some((id) => wantAcs.has(id))) out.push(...it.lines);
      }
    }
  }
  return out.join("\n").trim() + "\n";
}

// ---------------------------------------------------------------------- CLI

const USAGE = "usage: spec-extract.mjs <item doc> [--ac AC-1,AC-3] [--rules R-1,R-2]\n";
const LISTS = { "--ac": /^AC-\d+$/, "--rules": /^R-\d+$/ };

// { file, acs, rules } | { error }: `--ac` / `--rules` each take one
// comma-separated list of ids; anything else is the usage.
export function parseArgs(argv) {
  let file = null;
  const lists = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (Object.hasOwn(LISTS, arg)) {
      const value = argv[i + 1];
      if (lists[arg] || typeof value !== "string" || !value || value.startsWith("--")) return { error: USAGE };
      const ids = value.split(",").map((x) => x.trim());
      if (ids.some((id) => !LISTS[arg].test(id))) return { error: `${arg}: comma-separated ids (${value})\n${USAGE}` };
      lists[arg] = [...new Set(ids)];
      i += 1;
    } else if (arg.startsWith("--") || file !== null) {
      return { error: USAGE };
    } else {
      file = arg;
    }
  }
  if (file === null) return { error: USAGE };
  return { file, acs: lists["--ac"] ?? null, rules: lists["--rules"] ?? null };
}

// Every reader of the extract also learns which screens were drawn for the user
// (screens.mjs; in a slice, those of its ACs) and where the design system is,
// when the project has one and the item brought it (design-system.mjs).
function withUi(text, doc, acs = null) {
  const root = findRoot(process.cwd());
  const ds = loadConfig(root).designSystem;
  const sections = [screensSection(root, doc, acs), ds ? designSection(root, readState(root), ds) : null];
  return [text, ...sections.filter(Boolean)].join("\n");
}

import { runAsMain } from './run-as-main.mjs';
const mainArgv1 = process.argv[1];
const mainUrl = import.meta.url;
if (runAsMain(mainArgv1, mainUrl)) {
  const args = parseArgs(process.argv.slice(2));
  if (args.error) {
    process.stderr.write(args.error);
    exitAfterFlush(1);
  } else {
    let doc = null;
    try {
      doc = readFileSync(args.file, "utf8");
    } catch (e) {
      process.stderr.write(`spec-extract: ${args.file} not read: ${e?.code ?? e?.message ?? e}\n`);
      exitAfterFlush(1);
    }
    if (doc !== null && args.acs === null && args.rules === null) process.stdout.write(withUi(extractSpec(doc), doc));
    else if (doc !== null) {
      const knownAcs = sliceAcIds(doc);
      const knownRules = sliceRuleIds(doc);
      const missing = [
        ...(args.acs ?? []).filter((id) => !knownAcs.includes(id)),
        ...(args.rules ?? []).filter((id) => !knownRules.includes(id)),
      ];
      if (missing.length) {
        process.stderr.write(`${missing.map((id) => `${id} does not exist in the spec`).join("\n")}\n`);
        exitAfterFlush(1);
      } else process.stdout.write(withUi(extractSpec(doc, { acs: args.acs ?? [], rules: args.rules ?? [] }), doc, args.acs ?? []));
    }
  }
}
