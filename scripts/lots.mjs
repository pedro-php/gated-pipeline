// Feature agent-split-token-cut AC-6 / AC-7: the run-split plan of a role
// (`wf.mjs lots <implementer|test-writer> <plan.json>`). The orchestrator splits
// the test writing or the implementation into at most MAX_LOTS runs; every AC
// of the spec has exactly one owner run and every `R-n` at least one, so no
// behaviour of the spec is left without a test or an implementation.
//
//   validateLots(plan, { acs, rules, role, stage }) → { ok: true } | { ok: false, error }
//   specIdsOf(doc)  → { acs, rules }: the AC and R-n ids of an item doc
//   cleanLots(plan) → the plan with only { id, acs, rules, packages, mode }
//
// Never throws: a plan is data from a file an agent wrote, and the answer is a
// verdict, not a stack.

import { loadPackages } from "./packages.mjs";
import { parseExamples, noTableAcs, visibleRegrasLines } from "./spec-rows.mjs";
import { docSection } from "./state.mjs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { L } from "./locale.mjs";

export const MAX_LOTS = 6;
export const LOT_ROLES = ["implementer", "test-writer"];
// The one stage in which each role's plan is recorded.
export const LOT_STAGE = { "test-writer": "tests", implementer: "implementation" };
// Package names that are not in the registry: the rest of the tree.
export const LOT_EXTRA_PACKAGES = [".claude", "docs", "e2e", "root"];

const LOT_ID = /^[A-Za-z0-9-]{1,16}$/;
const AC_ID = /^AC-\d+$/;
const RULE_ID = /^R-\d+$/;
const FIELDS = ["id", "acs", "rules", "packages", "mode"];
import { engineProject } from "./plugin-root.mjs";
const HOOK_ROOT = engineProject();

const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const shown = (v) => {
  try {
    return JSON.stringify(v) ?? String(v);
  } catch {
    return String(v);
  }
};

// Every package name a run may declare: the registry's ids (a discovered
// package also by its bare `<name>`), plus the rest of the tree.
function knownPackages(root) {
  const names = new Set(LOT_EXTRA_PACKAGES);
  try {
    for (const e of loadPackages(root).entries) {
      names.add(e.id);
      if (e.kind === "package") names.add(String(e.id).split("/").pop());
    }
  } catch {
    // An unreadable registry leaves the fixed names: a plan naming an app is
    // refused rather than recorded unchecked.
  }
  return names;
}

const stringsMatching = (v, re) => Array.isArray(v) && v.every((x) => typeof x === "string" && re.test(x));

// The shape of one run, or the reason it is refused.
function runProblem(run, i, packages) {
  if (!isRecord(run)) return `run ${i + 1} is not an object { id, acs, rules, packages, mode }`;
  if (typeof run.id !== "string" || !LOT_ID.test(run.id))
    return `invalid id: ${shown(run.id)} (^[A-Za-z0-9-]{1,16}$)`;
  const id = run.id;
  const extra = Object.keys(run).filter((k) => !FIELDS.includes(k));
  if (extra.length) return `${id}: field(s) outside the plan: ${extra.join(", ")} (only id, acs, rules, packages, mode)`;
  if (!stringsMatching(run.acs, AC_ID)) return `${id}: invalid acs (an array of "AC-n")`;
  if (!stringsMatching(run.rules, RULE_ID)) return `${id}: invalid rules (an array of "R-n")`;
  if (run.acs.length === 0 && run.rules.length === 0) return `${id}: run with no AC and no R-n`;
  const twice = [...run.acs, ...run.rules].find((x, k, all) => all.indexOf(x) !== k);
  if (twice) return `${id}: ${twice} repeated in the run`;
  if (!Array.isArray(run.packages)) return `${id}: invalid packages (an array of names)`;
  if (run.packages.length === 0) return `${id}: empty packages`;
  const unknown = run.packages.find((p) => typeof p !== "string" || !packages.has(p));
  if (unknown !== undefined) return `${id}: unknown package ${shown(unknown)} (package registry, ${LOT_EXTRA_PACKAGES.join(", ")})`;
  if (typeof run.mode !== "string" || !(run.mode === "parallel" || /^after:./.test(run.mode)))
    return `${id}: invalid mode (parallel or after:<id>)`;
  return null;
}

function check(plan, ctx) {
  const c = isRecord(ctx) ? ctx : {};
  if (!Array.isArray(plan)) return "unreadable plan: not an array of runs";
  if (plan.length === 0) return "empty plan";
  if (plan.length > MAX_LOTS) return `more than ${MAX_LOTS} runs (${plan.length})`;
  if (!LOT_ROLES.includes(c.role)) return `invalid role: ${shown(c.role)} (${LOT_ROLES.join(" or ")})`;
  if (c.stage !== LOT_STAGE[c.role]) return `lots ${c.role} only in stage ${LOT_STAGE[c.role]} (item at ${shown(c.stage)})`;

  const packages = knownPackages(typeof c.root === "string" ? c.root : HOOK_ROOT);
  for (const [i, run] of plan.entries()) {
    const problem = runProblem(run, i, packages);
    if (problem) return problem;
  }
  const ids = plan.map((r) => r.id);
  const dup = ids.find((id, i) => ids.indexOf(id) !== i);
  if (dup) return `id ${dup} repeated`;
  for (const [i, run] of plan.entries()) {
    if (run.mode === "parallel") continue;
    const target = run.mode.slice("after:".length);
    if (!ids.slice(0, i).includes(target)) return `${run.id}: after points to a later or missing run (${target})`;
  }

  const specAcs = stringList(c.acs);
  const specRules = stringList(c.rules);
  const owners = new Map();
  for (const run of plan) {
    for (const ac of run.acs) {
      if (owners.has(ac)) return `${ac} in more than one run (${owners.get(ac)}, ${run.id})`;
      owners.set(ac, run.id);
    }
  }
  for (const ac of owners.keys()) if (!specAcs.includes(ac)) return `${ac} does not exist in the spec`;
  const planRules = new Set(plan.flatMap((r) => r.rules));
  for (const r of planRules) if (!specRules.includes(r)) return `${r} does not exist in the spec`;
  for (const ac of specAcs) if (!owners.has(ac)) return `${ac} has no run`;
  for (const r of specRules) if (!planRules.has(r)) return `${r} has no run`;
  return null;
}

const stringList = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);

export function validateLots(plan, ctx) {
  try {
    const error = check(plan, ctx);
    return error ? { ok: false, error } : { ok: true };
  } catch (e) {
    return { ok: false, error: `plan not checked: ${e?.message ?? e}` };
  }
}

// Only ids and names reach the state: the fields of a run, nothing else.
export function cleanLots(plan) {
  return plan.map((r) => ({ id: r.id, acs: [...r.acs], rules: [...r.rules], packages: [...r.packages], mode: r.mode }));
}

// The AC ids (each AC line of `## Specifications`, with its table or its
// `**No table:**`) and the `R-n` ids (bullets of `## Rules`) of a doc.
export function specIdsOf(doc) {
  const text = String(doc ?? "");
  const tabled = parseExamples(text).map((e) => e.ac);
  const acs = [...new Set([...tabled, ...noTableAcs(text)])];
  const lines = visibleRegrasLines(text) ?? (docSection(text, L("heading.rules")) ?? "").split("\n");
  const rules = [];
  for (const line of lines) {
    const m = String(line).match(/^\s*[-*]\s+\*\*(R-\d+)\*\*/);
    if (m && !rules.includes(m[1])) rules.push(m[1]);
  }
  return { acs, rules };
}
