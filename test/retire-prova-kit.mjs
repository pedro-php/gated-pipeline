// Shared fixture kit of fix retire-r1-prova-por-clean. Not a test file: `node --test` only picks up
// `*.test.mjs`, and makeRepo copies it as a hook module.
//
// It reads the cells of the approved example rows (spec-rows/retire-r1-prova-por-clean.json) into the
// hand-built facts object that `decide` and `retireRuleLines` take. The row values stay in the rows
// file; nothing here copies one.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
export const { specRows } = require('../../spec-rows/load.cjs');

export const SLUG = 'retire-r1-prova-por-clean';

// The code spans of a table cell, in order.
export const codes = (cell) => [...String(cell).matchAll(/`([^`]+)`/g)].map((m) => m[1]);

// Every `R-n` / `AC-n` id a cell names as a code span, in order, once.
export const idsIn = (cell) => [...new Set(codes(cell).filter((c) => /^(R|AC)-\d+$/.test(c)))];

export const sorted = (list) => [...list].sort();

// The reasons that talk about one rule: `R-1 not proven: …`, `R-1 has no test …`.
export const isRuleReason = (r) => /^R-\d+ /.test(r);

// The "retire problems" cell: a list, or undefined when the item has no such key (`—`, `key missing`).
export function problemsOf(cell) {
  const text = String(cell).trim();
  if (text === 'none') return [];
  if (text === '—' || /key missing|missing key|key absent/.test(text)) return undefined;
  const list = codes(text);
  if (!list.length) throw new Error(`retire-prova-kit: unknown problems cell: ${cell}`);
  return list;
}

// The "type" cell: `retire`, `fix`, `feature` as a code span, or `no type` (undefined).
export function typeOf(cell) {
  const [type] = codes(cell);
  if (type) return type;
  if (/no (?:type|kind)/.test(cell)) return undefined;
  throw new Error(`retire-prova-kit: unknown type cell: ${cell}`);
}

// Facts that give every other signal of `decide` as green: only what the rows flip is left.
export function factsOf({ type, ids, named = [], problems, verdict = 'PASS' }) {
  const f = {
    item: 'retire-r1-prova-por-clean',
    gate: { verdict, rows: [], rounds: 1 },
    acEvidence: ids.map((id) => ({
      id,
      text: 'text',
      tests: named.includes(id) ? [{ file: 'a.test.mjs', line: 3, name: `${id}: text` }] : [],
      verified: named.includes(id),
      proof: null,
    })),
    integrity: { weakenedTests: [], focusSkips: [], mutation: null, escapes: { specPageWaived: null } },
    risk: { tags: [], migrations: [] },
    e2e: 'spec created in e2e/tests/x.spec.ts',
    visual: { frontendTouched: false, candidates: [] },
    prose: { summary: 'summary', changed: ['something changed'], findings: [], visual: { images: [], declared: null }, notTested: [] },
    missing: [],
  };
  if (type !== undefined) f.type = type;
  if (problems !== undefined) f.retireProblems = problems;
  return f;
}
