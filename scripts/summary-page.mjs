#!/usr/bin/env node
// summary-page — renders the docs-stage summary page from the FACTS.
//
//   node .claude/hooks/summary-page.mjs --out <scratchpad>/summary.html
//   node .claude/hooks/summary-page.mjs --doc <path> --base <ref> --out <file>
//
// The page is generated, not hand-filled (summary-published-decision): the agent
// used to copy the shell and write the page from memory, which is where a
// published page drifted from its contract, leaked the shell's instruction
// comment and replaced the per-AC proof with "all 25 have a test". Here every
// line comes from `collectFacts()`; the only prose is what the agent wrote in
// the item doc, and the verdict comes from `decide()`.
//
// Same facts, same bytes.

import { templatePath } from "./plugin-root.mjs";
import { readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { collectFacts, CAP_SECTION, WEAKENED_TESTS_SECTION } from "./summary-facts.mjs";
import { FINDINGS_SECTION } from "./state.mjs";
import { cascadeLine } from "./cascade.mjs";
import { defaultDirs } from "./token-report.mjs";
import { L, locale } from "./locale.mjs";
import { originWord } from "./origin.mjs";

const SHELL = "docs/templates/artifact-page.html";

const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
// Doc prose keeps its `code` spans; everything else is escaped first.
const inline = (s) => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>");

const TONE = { MERGE: "ok", "MERGE WITH CONDITIONS": "warn", "DO NOT MERGE": "bad" };

function ul(items, render = inline, empty = `<p class="muted">${L("page.none")}</p>`) {
  if (!items?.length) return empty;
  return `<ul>${items.map((i) => `<li>${render(i)}</li>`).join("")}</ul>`;
}
const section = (title, body, cls = "card") => `<section class="${cls}"><h2>${esc(title)}</h2>${body}</section>`;

function stylesheet(root) {
  const path = templatePath(root, "artifact-page.html", locale());
  if (!existsSync(path)) return "";
  const m = readFileSync(path, "utf8").match(/<style>([\s\S]*?)<\/style>/);
  return m ? m[1].trim() : "";
}

// ------------------------------------------------------------------ budget
// summary-three-sections (user decision 22/09): Decision, In short and What changed
// share PAGE_TEXT_MAX visible characters. A fourth section, Findings and next
// steps, has its own ACHADOS_TEXT_MAX (gate-convergence-v2, 24/09). Both
// limits and the reserves doubled in pipeline-examples-autonomy (AC-36).
// Every other fact still weighs on the verdict through `decide()`; it just is
// not painted. Each fragment costs its length plus one — the space its tag
// becomes when read — so the count never undershoots what a reader sees.
export const PAGE_TEXT_MAX = 2000;
const TITLES = [L("page.decision"), L("heading.inShort"), L("heading.whatChanged")];
const MISSING = L("page.missing");
// The decision may not eat the prose: past this it gives way, unless the
// prose is short enough to leave it the room.
const DECISION_ROOM = 400;
const SUMMARY_RESERVE = 300;
const CHANGED_RESERVE = 240;
// gate-convergence-v2 AC-14 (user decision 24/09): a fourth section with its
// own budget, so explaining the findings never eats the decision's budget.
export const ACHADOS_TEXT_MAX = 1000;
// pipeline-examples-autonomy AC-37: the two mandatory warnings — what the
// round cap left unproven, which tests were weakened — get a section each,
// with its own budget, painted only when it applies.
export const WARN_TEXT_MAX = 500;

const chars = (s) => Array.from(String(s ?? ""));
// Charged by what the reader sees — the same `visibleText` the page is
// measured with — so a code span's backticks cost nothing.
const shown = (s) => chars(visibleText(inline(s))).length;
const cost = (s) => shown(s) + 1;
const costAll = (items) => items.reduce((n, s) => n + cost(s), 0);
// A cut through a code span leaves its opening backtick unpaired, printed.
function closeSpan(s) {
  if ((s.match(/`/g) ?? []).length % 2 === 0) return s;
  const i = s.lastIndexOf("`");
  return s.slice(0, i) + s.slice(i + 1);
}
// The longest prefix that, with its mark, shows at most n characters.
function cutTo(s, n) {
  const cp = chars(s);
  for (let k = cp.length - 1; k > 0; k--) {
    const cut = closeSpan(cp.slice(0, k).join("").trimEnd()) + "…";
    if (shown(cut) <= n) return cut;
  }
  return "…";
}

// As many items as fit in `room`, whole; the first that does not fit is cut to
// what is left, or — no room for it — the previous one is cut to carry the mark.
function fit(items, room) {
  const out = [];
  let used = 0;
  for (const s of items) {
    const n = cost(s);
    if (used + n <= room) {
      out.push(s);
      used += n;
      continue;
    }
    const left = room - used - 1;
    if (left >= 2) {
      const c = cutTo(s, left);
      out.push(c);
      used += cost(c);
    } else if (out.length) {
      const last = out.pop();
      out.push(cutTo(last, shown(last)));
    }
    return { items: out, used, cut: true };
  }
  return { items: out, used, cut: false };
}

// What a reader sees, the way AC-2 counts it.
export function visibleText(html) {
  return String(html)
    .replace(/<title>[\s\S]*?<\/title>/g, " ")
    .replace(/<style>[\s\S]*?<\/style>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function layout(f) {
  const d = f.decision;
  const summary = f.prose.summary ? [f.prose.summary] : [];
  const changed = f.prose.changed ?? [];
  const detail = [d.action, baseLine(f), ...d.reasons, ...d.conditions].filter(Boolean);
  const proseCost = (items) => (items.length ? costAll(items) : cost(MISSING));

  let avail = PAGE_TEXT_MAX - costAll(TITLES) - cost(d.verdict);
  const sCost = proseCost(summary);
  const cCost = proseCost(changed);
  const reserve = Math.min(sCost, SUMMARY_RESERVE) + Math.min(cCost, CHANGED_RESERVE);
  const dRoom = Math.min(Math.max(DECISION_ROOM, avail - sCost - cCost), avail - reserve);
  const dec = fit(detail, dRoom);
  avail -= dec.used;
  const sum = summary.length ? fit(summary, avail - Math.min(cCost, CHANGED_RESERVE)) : null;
  avail -= sum ? sum.used : cost(MISSING);
  const chg = changed.length ? fit(changed, avail) : null;

  const [action, ...rest] = dec.items;
  let decBody = `<p class="verdict ${TONE[d.verdict]}-text">${esc(d.verdict)}</p>`;
  if (action) decBody += `<p class="action">${inline(action)}</p>`;
  if (rest.length) decBody += ul(rest);
  const miss = `<p class="bad-text">${MISSING}</p>`;
  const html = [
    section(TITLES[0], decBody, `card decision ${TONE[d.verdict]}`),
    section(TITLES[1], sum ? `<p>${inline(sum.items[0] ?? "")}</p>` : miss),
    section(TITLES[2], chg ? ul(chg.items, inline, "") : miss),
  ].join("\n");
  const truncated = [dec.cut, sum?.cut, chg?.cut].flatMap((c, i) => (c ? [TITLES[i]] : []));
  const findings = findingsSection(f);
  if (findings.cut) truncated.push(FINDINGS_SECTION);
  return { html, findings: findings.html, truncated };
}

// The gate in one generated line — the rounds it took, what it confirmed,
// what it left for later — then the agent's bullets from the doc.
export function gateLine(f) {
  const g = f.gate ?? {};
  const rows = g.rows ?? [];
  const confirmed = rows.filter((r) => /CONFIRMED/i.test(r.result ?? "")).length;
  const deferred = rows.filter((r) => /deferred|open/i.test(r.result ?? "")).length;
  // feature token-diet AC-20: a lens the fold kept off the panel is named
  // here, so nobody approves the merge without knowing it did not run.
  const folded = (Array.isArray(g.folded) ? g.folded : []).filter((x) => x && typeof x.lens === "string");
  const foldText = folded.length
    ? ` · lens(es) folded at preflight: ${folded
        .map((x) => `${x.lens} (${x.soloConfirmed ?? 0} confirmed by it alone in ${x.runs ?? "?"} runs)`)
        .join(", ")}`
    : "";
  return (
    `Gate: round ${g.rounds ?? 0}/${g.roundCap ?? 3} · ${confirmed} confirmed · ` +
    `${deferred} deferred · ${(g.retries ?? []).length} retry(s)${foldText}`
  );
}

// pipeline-examples-autonomy AC-58: the live mutants outside a risk axis are a
// warning, but never just a number nobody opens — up to SURVIVORS_SHOWN of
// them by `path:line`, then `(+K)`. K counts the live MUTANTS not shown — the
// number the condition gives minus the entries listed — so two mutants on one
// line are not read as one (AC-58.i). Null when there is none.
export const SURVIVORS_SHOWN = 5;
export function survivorsLine(f) {
  const live = f.integrity?.liveWarnings ?? [];
  if (!live.length) return null;
  const shown = live.slice(0, SURVIVORS_SHOWN);
  const total = f.integrity?.liveWarningMutants;
  const more = (Number.isInteger(total) && total >= live.length ? total : live.length) - shown.length;
  return `Live mutants (warning): ${shown.join(", ")}${more > 0 ? ` (+${more})` : ""}`;
}

// fix gate-mutate-go-no-mutable-sites: the changed sources the last premutate
// could not mutate, never in one list — `No mutants` is neutral (no token the
// tool mutates: struct fields, wiring), `Mutation never reached` is the gate
// failure (mutable code the tool never ran on). Up to SURVIVORS_SHOWN paths
// each, then `(+K)`. No line for an empty list; never throws.
export function mutationReachLines(f) {
  const r = f && typeof f === "object" ? f.gate?.premutateReach : null;
  if (!r || typeof r !== "object") return [];
  const line = (label, list) => {
    const paths = Array.isArray(list) ? list.filter((p) => typeof p === "string" && p) : [];
    if (!paths.length) return null;
    const more = paths.length - SURVIVORS_SHOWN;
    return `${label}: ${paths.slice(0, SURVIVORS_SHOWN).join(", ")}${more > 0 ? ` (+${more})` : ""}`;
  };
  return [line("No mutants (nothing to mutate)", r.noMutants), line("Mutation never reached", r.unreached)].filter(Boolean);
}

// feature mutate-only-what-changed AC-12: the proof (and the estimate) the last
// premutate carried instead of re-proving — counts and a tree prefix only, no
// file name. Null unless the premutate was incremental. Never a decision
// condition: the accepted risk, written where whoever approves the merge reads.
export function carryLine(f) {
  const c = f && typeof f === "object" ? f.gate?.premutateCarry : null;
  if (!c || typeof c !== "object" || c.mode !== "incremental") return null;
  const count = (n) => Number.isInteger(n) && n >= 0;
  if (typeof c.baseTree !== "string" || !count(c.remutated) || !count(c.carried)) return null;
  const mutation = f.integrity?.mutation;
  const sampled = mutation && typeof mutation === "object" && Object.values(mutation).some((m) => m?.sampling);
  return (
    `Incremental mutation proof: ${c.remutated} line(s) remutated, ${c.carried} carried from tree ` +
    `${c.baseTree.slice(0, 8)} — a carried mutant was not re-proven against changes outside the remutated lines` +
    (sampled ? "; estimate over an accumulated sample" : "")
  );
}

// Feature agent-split-token-cut AC-13: one `Run plan:` line per role with
// a plan (`facts.lots`, from `wf.mjs lots`) — the number of runs and how they
// ran: the parallel runs joined by ∥, then each `<id> after <id>`. Only ids that
// pass the plan's id rule are printed; a role without a run has no line.
const LOT_ROLE_ORDER = ["test-writer", "implementer"];
const LOT_ID = /^[A-Za-z0-9-]{1,16}$/;
export function lotsLines(f) {
  const lots = f && typeof f === "object" && f.lots && typeof f.lots === "object" ? f.lots : {};
  const lines = [];
  for (const role of LOT_ROLE_ORDER) {
    const runs = (Array.isArray(lots[role]) ? lots[role] : []).filter(
      (r) =>
        r &&
        typeof r.id === "string" &&
        LOT_ID.test(r.id) &&
        (r.mode === "parallel" || (typeof r.mode === "string" && r.mode.startsWith("after:") && LOT_ID.test(r.mode.slice(6))))
    );
    if (!runs.length) continue;
    const parallel = runs.filter((r) => r.mode === "parallel").map((r) => r.id);
    const after = runs.filter((r) => r.mode !== "parallel").map((r) => `${r.id} after ${r.mode.slice(6)}`);
    const modes = [...(parallel.length ? [parallel.join(" ∥ ")] : []), ...after].join(", ");
    lines.push(`Run plan: ${role} ${runs.length} ${runs.length === 1 ? "run" : "runs"} — ${modes}`);
  }
  return lines;
}

// Test-redundancy-reduce AC-29: information for whoever approves the merge,
// never a condition of decide(). The locked tests that took an allowed append
// (`testLock.appends`) in one line; null when there is none.
export function lockAppendsLine(f) {
  const files = (Array.isArray(f?.testLock?.appends) ? f.testLock.appends : []).filter((x) => typeof x === "string" && x);
  return files.length ? `Append to a locked test: ${files.join(" · ")}` : null;
}

// At most one line for the new test files the doc justifies in
// `## New test files`: the file and reason when there is one, a count
// when there are several (the doc keeps the detail).
export function justifiedFilesLine(f) {
  const valid = (Array.isArray(f?.justifiedFiles) ? f.justifiedFiles : []).filter((j) => j && typeof j.file === "string" && j.file);
  if (valid.length === 0) return [];
  if (valid.length === 1) return [`New test file justified: ${valid[0].file} — ${valid[0].reason ?? ""}`];
  return [`New test files justified: ${valid.length} (files and reasons in "${L("heading.newTestFiles")}" in the doc)`];
}

// retire-r1-proof-by-clean AC-3: information for whoever approves the merge, never a condition of
// decide(). One line per `R-n` of a retire whose check found no problem.
export function retireRuleLines(f) {
  if (f?.type !== "retire" || (Array.isArray(f.retireProblems) && f.retireProblems.length)) return [];
  return (Array.isArray(f.acEvidence) ? f.acEvidence : [])
    .filter((a) => typeof a?.id === "string" && /^R-\d+$/.test(a.id))
    .map((a) => `${a.id} proven by retire.mjs check`);
}

// retire-lane-llm-speedup AC-22: what the new flow spent — subjects read, candidates, Stryker runs and
// minutes (the token cost stays in the generated `## Token cost`). `retire` is `facts.retire`.
// defect-origin-trace AC-8: the origin of the defect, from the final line of `## Origin`, and
// each line that diverges from it. Generated, so it is paid from the section's budget.
export function originPageLines(f) {
  const final = f?.origin?.final;
  if (!final) return [];
  // The doc's own words (locale.mjs): the engine keeps the canonical ones.
  const slugs = (e) => (Array.isArray(e.origins) && e.origins.length ? e.origins.map((o) => originWord("slug", o)).join(", ") : "—");
  const cls = (e) => originWord("class", e.class);
  return [
    `${L("heading.origin")}: ${cls(final)} · ${slugs(final)} · ${L("origin.field.confidence")} ${originWord("confidence", final.confidence)}`,
    ...(f.origin.divergences ?? []).map((d) => `${L("origin.diverges")} ${originWord("source", d.source)}: ${cls(d)} · ${slugs(d)}`),
  ];
}

export function retireCostLine(retire) {
  const n = (x) => (Number.isFinite(x) ? x : 0);
  return `Subjects read: ${n(retire?.subjects)} · candidates: ${n(retire?.approved)} · Stryker: ${n(retire?.strykerRuns)} runs, ${n(retire?.strykerMinutes)} min`;
}

// The base a /hotfix recorded, on the decision card: null for an item on the configured base path.
export function baseLine(f) {
  const b = f?.base;
  if (!b?.item) return null;
  return `Base: ${b.item} — ${b.backTo ? "emergency path" : "normal path"}`;
}
// A merge into a base other than the configured one leaves that base ahead: the back-merge is a
// mandatory next step, first in the findings and next steps.
export function backMergeLine(f) {
  const b = f?.base;
  if (!b?.item || !b.backTo) return null;
  return `Next step (mandatory, after the merge): merge ${b.item} into ${b.backTo} — ${b.item} is then ahead of ${b.backTo}`;
}

function findingsSection(f) {
  // Generated lines first, never cut: the gate line, the premutate's carry,
  // the survivors, the locked-test appends and justified new test files, then
  // the run-split plans. All are paid from the section's budget; the agent's
  // bullets get what is left.
  const generated = [backMergeLine(f), gateLine(f), ...originPageLines(f), carryLine(f), ...mutationReachLines(f), survivorsLine(f), lockAppendsLine(f), ...justifiedFilesLine(f), ...lotsLines(f), ...retireRuleLines(f), ...(f?.type === "retire" && f.retire ? [retireCostLine(f.retire)] : []), cascadeLine(f.cascade)].filter(Boolean);
  const bullets = f.prose?.findings ?? [];
  const room = ACHADOS_TEXT_MAX - cost(FINDINGS_SECTION) - costAll(generated);
  const fitted = bullets.length ? fit(bullets, room) : null;
  const body = fitted
    ? ul([...generated, ...fitted.items])
    : `${ul(generated)}<p class="bad-text">${MISSING}</p>`;
  return { html: section(FINDINGS_SECTION, body), cut: !!fitted?.cut };
}

// One warning section, or nothing when it does not apply. An old item (no
// `flow`) was never asked to write it: there it shows only when written.
function warnSection(f, title, applies, items) {
  if (!applies || (!items.length && f.flow !== 2)) return { html: "", cut: false };
  const fitted = items.length ? fit(items, WARN_TEXT_MAX - cost(title)) : null;
  const body = fitted ? ul(fitted.items, inline, "") : `<p class="bad-text">${MISSING}</p>`;
  return { html: section(title, body), cut: !!fitted?.cut };
}

// token-ledger AC-8: the cost section, painted after Findings and next steps, outside the three limits.
// No facts.tokens (an old caller) paints nothing; the per-role table never reaches the page.
const dots = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
const usdText = (n) => (n === null || n === undefined ? "?" : n.toFixed(2).replace(".", ","));
function tokensSection(t) {
  if (!t || typeof t !== "object") return "";
  const title = L("heading.tokenCost");
  if (t.unavailable !== undefined) return section(title, `<p class="muted">${esc(`token cost unavailable — ${t.unavailable}`)}</p>`, "card tokens");
  const stages = Array.isArray(t.stages) ? t.stages : [];
  const sum = (k) => stages.reduce((n, s) => n + (s[k] ?? 0), 0);
  const unpriced = Array.isArray(t.unpriced) && t.unpriced.length ? ` (unpriced: ${t.unpriced.join(", ")})` : "";
  const totalLine =
    `<p>Total: ${dots(t.total)} tokens · ${unpriced ? `≥ US$ ${usdText(t.usdMin ?? t.usd)}` : `US$ ${usdText(t.usd)}`}${unpriced} · cut ${esc(t.cut)} (${esc(t.cutLabel)})</p>`;
  const row = (name, s, usd) =>
    `<tr><td>${esc(name)}</td>${["input", "cacheWrite5m", "cacheWrite1h", "cacheRead", "output"].map((k) => `<td>${dots(s[k] ?? 0)}</td>`).join("")}<td>${usdText(usd)}</td></tr>`;
  const totals = Object.fromEntries(["input", "cacheWrite5m", "cacheWrite1h", "cacheRead", "output"].map((k) => [k, sum(k)]));
  // The total row is the doc's: the exact sum rounded once (the Total line's value, `?` with an unpriced
  // call) — never the sum of the stage rows, each already rounded to cents (R-2).
  const usdTotal = t.usd;
  const table =
    `<table><thead><tr>${L("page.tokenColumns").split("|").map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>` +
    stages.map((s) => row(s.stage, s, s.usd)).join("") +
    row("total", totals, usdTotal) +
    "</tbody></table>";
  return section(title, totalLine + table, "card tokens");
}

function build(f, css) {
  const { html, findings, truncated } = layout(f);
  const cap = warnSection(f, CAP_SECTION, !!f.gate?.capReached, f.prose?.capWarnings ?? []);
  const weak = warnSection(f, WEAKENED_TESTS_SECTION, !!f.integrity?.weakening?.applies, f.prose?.weakenedTests ?? []);
  if (cap.cut) truncated.push(CAP_SECTION);
  if (weak.cut) truncated.push(WEAKENED_TESTS_SECTION);
  const measure = (h) => chars(visibleText(h)).length;
  const tokens = tokensSection(f.tokens);
  const page = [
    `<title>${L("page.summaryTitle")} — ${esc(f.item ?? "item")}</title>`,
    `<style>\n${css}\n</style>`,
    `<div class="wrap" lang="${locale()}">`,
    "<main>",
    html,
    findings,
    ...(tokens ? [tokens] : []),
    ...[cap.html, weak.html].filter(Boolean),
    "</main>",
    "</div>",
  ].join("\n");
  return {
    page,
    truncated,
    textLength: measure(html),
    findingsTextLength: measure(findings),
    capTextLength: measure(cap.html),
    weakenedTextLength: measure(weak.html),
    tokensTextLength: measure(tokens),
  };
}

// The Artifact service wraps the page in its own doctype/html/head/body; a
// page bringing its own nests one document inside another. So: <title> and
// <style> first, then content (post-cap fix, user decision 21/09).
export function renderPage(f, css = "") {
  return build(f, css).page;
}

// token-ledger AC-8: --out recalculates the item's section (cut = now, label page) before the facts are
// read. Soft: a failure here is only a section that stays as it was (or absent), never `missing` nor the
// verdict. Returns false when no transcripts directory exists, so the page can say so.
function runLedger(doc) {
  try {
    const dirs = process.env.TOKEN_LEDGER_ROOT ? [process.env.TOKEN_LEDGER_ROOT] : defaultDirs();
    const found = dirs.some((d) => {
      try {
        return statSync(d).isDirectory();
      } catch {
        return false;
      }
    });
    if (!found) return false;
    const script = join(dirname(fileURLToPath(import.meta.url)), "token-ledger.mjs");
    spawnSync(process.execPath, [script, "item", "--write", ...(doc ? ["--doc", doc] : [])], { cwd: process.cwd(), encoding: "utf8", timeout: 120000 });
  } catch {
    /* the page goes on without the cost */
  }
  return true;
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
  const out = flag("--out");
  const transcripts = out ? runLedger(flag("--doc")) : true;
  const facts = collectFacts({ docFlag: flag("--doc"), baseFlag: flag("--base") });
  if (!transcripts && facts.tokens?.unavailable === "section missing") {
    // No transcripts directory: the page still paints the block, with the reason.
    facts.tokens = { unavailable: "transcripts not found" };
  }
  const { page, truncated, ...lengths } = build(facts, stylesheet(facts.root));
  const html = page + "\n";
  if (out) {
    writeFileSync(out, html);
    process.stdout.write(
      JSON.stringify({ out, verdict: facts.decision.verdict, missing: facts.missing, ...lengths, truncated }) + "\n"
    );
  } else process.stdout.write(html);
}
