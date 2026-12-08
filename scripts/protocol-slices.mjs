// The pipeline protocol in slices (feature token-diet). An agent reads the
// rules of the stage it is in, not the whole protocol: `core` is
// `.claude/skills/_pipeline/pipeline.md` (header, state CLI, path rules) and
// every other slice is `.claude/skills/_pipeline/stages/<id>.md`.
// `wf.mjs start` / `wf.mjs stage <next>` reply with the slices of the stage
// they enter (`protocol.slices`, their text in `protocol.markdown`) and name
// the ones the stage pulls later (`protocol.more`); `wf.mjs protocol <id>`
// prints any slice, and `wf.mjs protocol` lists them.
//
// A slice is never empty: a missing or empty file throws, so a stage never
// starts with a rule silently absent.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { VENDORED, PLUGIN_ROOT } from "./plugin-root.mjs";
import { TABLE, locale } from "./locale.mjs";

// In the order of the spec's map (AC-2): the core, the cross-stage rules,
// then the stages from specs to the merge, the gate's slices in between.
export const SLICE_IDS = Object.freeze([
  "core",
  "agents",
  "specs",
  "pages",
  "tests",
  "implementation",
  "validation",
  "validation-mechanic",
  "validation-judges",
  "validation-vote",
  "validation-fix",
  "validation-proof",
  "mechanic-checklist",
  "mechanic-conventions",
  "mechanic-integrity",
  "mechanic-facts",
  "hotfix-gate",
  "history",
  "docs",
  "merge",
]);

// The most bytes a slice may hold (R-2): what one read costs an agent.
export const PROTOCOL_SLICE_MAX = 8192;

// A vendored copy reads the protocol the project holds; the plugin reads its
// own (protocol/ next to scripts/), whatever project it serves.
const PROTOCOL_DIR = VENDORED ? join(".claude", "skills", "_pipeline") : "protocol";
const base = (root) => (VENDORED ? root : PLUGIN_ROOT);

// The file of slice `id`, relative to the repository root.
function sliceRel(id) {
  return id === "core" ? join(PROTOCOL_DIR, "pipeline.md") : join(PROTOCOL_DIR, "stages", `${id}.md`);
}

// The text of slice `id`, exactly as its file holds it. Throws on an unknown
// id, a missing file, an unreadable one, or one with nothing but blanks.
export function sliceText(root, id) {
  if (typeof id !== "string" || !SLICE_IDS.includes(id)) throw new Error(`unknown slice '${id}'`);
  const rel = sliceRel(id);
  let text;
  try {
    text = readFileSync(join(base(root), rel), "utf8");
  } catch (e) {
    if (e?.code === "ENOENT") throw new Error(`slice file missing: ${rel}`);
    throw new Error(`slice file unreadable: ${rel} (${e?.code ?? e?.message ?? e})`);
  }
  if (text.trim() === "") throw new Error(`slice file empty: ${rel}`);
  return text;
}

// Every slice, in SLICE_IDS order, joined by a newline: the whole protocol.
export function protocolText(root) {
  return SLICE_IDS.map((id) => sliceText(root, id)).join("\n");
}

// A repository carries the protocol when its protocol directory exists. The
// hook fixtures have none: there `wf` replies without a `protocol` key. Where
// it exists, every slice a move names must read, or the move is refused.
export function protocolPresent(root) {
  return existsSync(join(base(root), PROTOCOL_DIR));
}

// What the gate pulls after `validation` (feature/fix), by `wf.mjs protocol <id>`.
const GATE_MORE = Object.freeze([
  "validation-mechanic",
  "validation-judges",
  "validation-vote",
  "validation-fix",
  "validation-proof",
  "mechanic-checklist",
  "mechanic-conventions",
  "mechanic-integrity",
  "mechanic-facts",
  "history",
]);

const FULL_LANE = Object.freeze({
  start: { slices: ["core", "agents", "specs", "pages"], more: [] },
  specs: { slices: ["specs", "agents", "pages"], more: [] },
  tests: { slices: ["tests", "agents"], more: [] },
  implementation: { slices: ["implementation", "agents"], more: [] },
  validation: { slices: ["validation", "agents"], more: GATE_MORE },
  docs: { slices: ["docs", "pages", "merge"], more: [] },
});

// /hotfix has its own rules in its SKILL.md: it takes the core and the
// agents rule at start, its one-judge gate at validation, and the pages and
// merge at docs.
const HOTFIX_LANE = Object.freeze({
  start: { slices: ["core", "agents"], more: [] },
  tests: { slices: ["agents"], more: [] },
  implementation: { slices: ["agents"], more: [] },
  validation: { slices: ["hotfix-gate", "agents"], more: ["mechanic-conventions"] },
  docs: { slices: ["docs", "pages", "merge"], more: [] },
});

// /retire has its own rules in its SKILL.md (like /hotfix), so it adds no slice: ids already in
// SLICE_IDS only. No implementation stage: a retire never changes code.
const RETIRE_LANE = Object.freeze({
  start: { slices: ["core", "agents", "pages"], more: [] },
  specs: { slices: ["agents", "pages"], more: [] },
  tests: { slices: ["agents"], more: [] },
  validation: { slices: ["agents", "mechanic-conventions"], more: [] },
  docs: { slices: ["docs", "pages", "merge"], more: [] },
});

// `{ slices, more }` of item type `type` entering `stage` (`start` for the
// reply of `wf.mjs start`), or null for a stage the lane does not have.
export function stageSlices(type, stage) {
  const lane = type === "hotfix" ? HOTFIX_LANE : type === "retire" ? RETIRE_LANE : FULL_LANE;
  const entry = Object.hasOwn(lane, stage) ? lane[stage] : null;
  return entry ? { slices: [...entry.slices], more: [...entry.more] } : null;
}

// The `protocol` key of a reply: `{ slices, more, markdown }`. Every slice of
// both lists is read here, so a missing one throws before the caller writes
// anything; `markdown` is the text of `slices`, joined by a blank line.
export function stageProtocol(root, type, stage) {
  const entry = stageSlices(type, stage);
  if (!entry) return null;
  const texts = entry.slices.map((id) => sliceText(root, id));
  for (const id of entry.more) sliceText(root, id);
  const glossary = docGlossary();
  return { slices: entry.slices, more: entry.more, markdown: [...texts, ...(glossary ? [glossary] : [])].join("\n\n") };
}

// The protocol names the item doc's headings and labels in English. A project
// whose docs are in another language (`locale` in gated.config.json) gets the
// pairs with every stage's slices: the doc and its template use the right
// column, and so does every heading an agent writes. null for `en`.
export function docGlossary(loc = locale()) {
  if (loc === "en") return null;
  const rows = Object.entries(TABLE)
    .filter(([key, row]) => (key.startsWith("heading.") || key.startsWith("label.") || key.startsWith("column.")) && !key.endsWith("Re") && row.en !== row[loc])
    .map(([, row]) => `| ${row.en} | ${row[loc]} |`);
  return [
    `### Doc language: ${loc}`,
    `This project's item docs are written in ${loc}: every heading, label and column the protocol names in English is written as below, and so is the prose.`,
    "",
    `| protocol | ${loc} |`,
    "|---|---|",
    ...rows,
  ].join("\n");
}
