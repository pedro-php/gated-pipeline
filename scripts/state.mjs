// Shared helpers for gated-pipeline workflow hooks.
// Zero dependencies (Node stdlib only) so hooks start fast and need no install.
// Everything is resolved relative to the project/worktree root, so the same
// committed hooks work independently inside every git worktree.

import { readFileSync, existsSync, writeFileSync, mkdirSync, renameSync, rmSync, appendFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, isAbsolute, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { rowsFingerprint, checkExamples, visibleRegrasLines } from "./spec-rows.mjs";
import { goFork, packageDirOf, sourceDirsOf, specFilesAreTests } from "./packages.mjs";
import { exitAfterFlush } from "./exit-after-flush.mjs";
import { waiverClause } from "./interview.mjs";
import { findProjectRoot, engineProject, cli as gcli } from "./plugin-root.mjs";
import { loadConfig, configBase, hotfixBasesOf, itemBase } from "./config.mjs";
import { L } from "./locale.mjs";
import { screensFingerprint, screensProblem } from "./screens.mjs";

export const STAGES = ["specs", "tests", "implementation", "validation", "docs", "done"];

// Gate rounds per item. Hard: there is deliberately no extension — rounds
// past the third mostly reviewed the previous round's own fixes (Aug–Sep
// 2026). Single source for `wf`, `gate-mutate` and `gate-mechanic`
// (gate-convergence-v2 AC-7); /hotfix runs one round.
export const ROUND_CAP = 3;
export const capFor = (type) => (type === "hotfix" ? 1 : ROUND_CAP);

// What file classes each stage is allowed to write. "other" (configs,
// package.json, the state files themselves) is always allowed.
export const STAGE_ALLOWS = {
  specs: new Set(["docs", "other"]),
  tests: new Set(["docs", "other", "test"]),
  implementation: new Set(["docs", "other", "test", "src"]),
  validation: new Set(["docs", "other", "test", "src"]),
  docs: new Set(["docs", "other", "test", "src"]),
  done: new Set(["docs", "other", "test", "src"]),
};

// Read the hook payload delivered on stdin as JSON. Returns {} on any problem
// so a malformed payload never hard-fails a tool call.
export function readHookInput() {
  try {
    return JSON.parse(readFileSync(0, "utf8") || "{}");
  } catch {
    return {};
  }
}

// Walk up from a starting directory to find the project root (the dir that
// contains a `.claude` directory). Falls back to the start dir.
export function findRoot(startDir) {
  return findProjectRoot(startDir);
}

// The root that owns THESE hook files. Used only as a LAST RESORT and by
// `wf.mjs` to detect a script/cwd split — never as the primary key. The
// harness runs "$CLAUDE_PROJECT_DIR/.claude/hooks/...", i.e. the main
// checkout's copy, even for a worktree session, so the script's location does
// NOT identify the tree being worked on. The session's cwd does.
export function ownRoot() {
  return engineProject();
}

// An item older than this is treated as abandoned and stops gating.
// Without it, a crashed session leaves a current.json that blocks the Stop
// hook of every later, unrelated conversation started in that tree.
export const STALE_MS = 12 * 60 * 60 * 1000;

// Wall-clock stamp written on every state mutation, so staleness is measurable.
export function stamp(state) {
  return { ...state, touched: new Date().toISOString() };
}

// A state object only gates when it is fresh AND belongs to this session.
// Legacy states (no `touched`) count as stale — they predate this check and
// are exactly the abandoned ones that caused the loops.
export function isLive(state, sessionId) {
  if (!state || !state.touched) return false;
  if (state.session && sessionId && state.session !== sessionId) return false;
  return Date.now() - (Date.parse(state.touched) || 0) < STALE_MS;
}

// The MAIN checkout of the repository `dir` belongs to — the same path from
// every worktree. Approvals live there (feature pipeline-pl-1-33, PL-27): the
// user answers the merge question inside an item worktree, while
// merge-approved and the merge guard run from the main checkout; a
// per-worktree file was never seen.
// `--git-common-dir` is the main checkout's `.git` from any worktree.
export function mainRoot(dir) {
  const start = resolve(dir || process.cwd());
  const r = spawnSync("git", ["rev-parse", "--git-common-dir"], { cwd: start, encoding: "utf8" });
  const common = r.status === 0 ? r.stdout.trim() : "";
  if (!common) return findRoot(start);
  const abs = isAbsolute(common) ? common : resolve(start, common);
  // A bare repo or a submodule's modules dir has no checkout above it.
  return abs.split(sep).pop() === ".git" ? dirname(abs) : findRoot(start);
}

export function approvalsDir(dir) {
  return join(mainRoot(dir), ".claude", "state", "approvals");
}

export function stateDir(root) {
  return join(root, ".claude", "state");
}
export function statePath(root) {
  return join(stateDir(root), "current.json");
}
export function prefsPath(root) {
  return join(stateDir(root), "prefs.json");
}

export function readState(root) {
  const file = statePath(root);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

export function writeState(root, state) {
  mkdirSync(stateDir(root), { recursive: true });
  // Temp file + rename, like the state lists: a hook that reads the state
  // while wf writes it never sees half a file.
  const tmp = `${statePath(root)}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n");
  renameSync(tmp, statePath(root));
  return state;
}

// ------------------------------------ feature pipeline-examples-autonomy
// An item started before the new flow has no `flow`: it keeps the rules it was
// started under (its `mode`, no spec approval, no freeze, no mandatory page
// sections). `wf.mjs start` stamps `flow: 2`; such an item never falls back.
export const isLegacy = (state) => state?.flow !== 2;

// Deliberately narrow: the doc templates ship a placeholder under the
// published-page headings, and a check that accepts "https://claude.ai/…"
// would wave through every untouched template. A real artifact URL is ASCII
// and has a path.
const ARTIFACT_LINK = /https:\/\/claude\.ai\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]{4,}/;
// A heading whose section carries a claude.ai link. Anything else — the
// heading alone, a "TODO", a local path — does not count as published.
export function hasPublished(doc, heading) {
  return publishedLink(doc, heading) !== null;
}
// The first claude.ai link of the doc section `heading`, or null.
export function publishedLink(doc, heading) {
  if (!doc) return null;
  const m = doc.match(new RegExp(`^##\\s+${heading}\\s*$([\\s\\S]*?)(?=^##\\s|$(?![\\s\\S]))`, "m"));
  // A markdown link `[t](url)` or `<url>` closes the url: the closing marks are no part of it.
  return (m && m[1].match(ARTIFACT_LINK)?.[0].replace(/[)\]>.,;]+$/, "")) || null;
}

// --- published pages: recorded in the item state, not linked from the doc --------------------
// The pages are temporary (deleted once the item is merged), so a link in the doc would go dead.
// `gated wf page <kind> <url>` records each one in `state.pages`; the gates read it from there. A
// link under the doc's old heading still counts, for an item that began before the state did.
export const PAGE_KINDS = Object.freeze({ spec: "heading.publishedSpec", plan: "heading.publishedPlan", summary: "heading.publishedSummary" });
const PAGE_URL = new RegExp(`^${ARTIFACT_LINK.source}$`);
export const isPageUrl = (url) => typeof url === "string" && PAGE_URL.test(url) && !/[()[\]]/.test(url);
// The page kinds an item of `type` publishes.
export const pageKindsOf = (type) => (type === "retire" ? ["plan", "summary"] : type === "hotfix" ? ["summary"] : ["spec", "summary"]);
// The url of the page `kind` of the item: the one recorded in its state, else (an item from before)
// the doc's link under the old heading. null = not published.
export function pageUrl(state, doc, kind) {
  const own = state?.pages?.[kind];
  if (isPageUrl(own)) return own;
  return publishedLink(doc, L(PAGE_KINDS[kind]));
}
// The refusal text when page `kind` is missing.
export const pageMissing = (kind) => `publish the ${kind} page and record its link with \`${gcli("wf")} page ${kind} <url>\``;

// The questions whose answer a hook records (answer-gate.mjs). `wf` prints
// them and the hook rebuilds them from the tree at answer time, so both sides
// share these builders: a question put together by hand never matches
// (mainlineQuestionFor, further down, is one of them too).
export function specQuestionFor(state, doc, root = findRoot(process.cwd())) {
  // The drawn screens have a fingerprint of their own (screens.mjs), named only when there are any.
  const screens = screensFingerprint(root, doc);
  return {
    question:
      `Approve the spec of ${state.slug}${waiverClause(state, root)}? ` +
      `(fingerprint ${rowsFingerprint(doc).slice(0, 8)}${screens ? ` · screens ${screens.slice(0, 8)}` : ""})`,
    approve: "Approve spec",
    reject: "Revise spec",
  };
}

export const examplesText = (problems) => problems.map((p) => `${p.ac} (${p.problem})`).join(", ");

// Why the spec of this item cannot be put to the user yet; null = ask.
export function specQuestionRefusal(state, doc, root = findRoot(process.cwd())) {
  if (!state) return "no active item";
  if (state.stage !== "specs" || !["feature", "fix"].includes(state.type))
    return `the spec is approved only in the 'specs' stage of a /feature or /fix (this ${state.type} is at '${state.stage}')`;
  if (!doc) return `the spec doc ${state.artifacts?.doc ?? ""} does not exist`;
  const problems = checkExamples(doc);
  if (problems.length) return `the example tables have problems: ${examplesText(problems)}`;
  const screens = screensProblem(root, doc);
  if (screens) return screens;
  if (!pageUrl(state, doc, "spec")) return `${pageMissing("spec")} before asking`;
  return null;
}

// Verdicts that let an approved branch merge without an override.
export const ALLOWING = new Set(["MERGE", "MERGE WITH CONDITIONS"]);
// `verdict` is the page decision, or "unavailable" when none can be computed.
// `refusal` ({ dev, red }) is the current record of a red pre-merge check: one question names the page and
// the red lines, and its single approve label is the override.
// `base`: the branch the item merges into (itemBase), `development` when not given.
export function mergeQuestionFor(branch, sha, verdict, refusal, base = "development") {
  const red = Array.isArray(refusal?.red) && typeof refusal?.dev === "string" ? refusal : null;
  const checks = red ? ` · red checks (${base} @ ${red.dev.slice(0, 8)}): ${red.red.join(" · ")}` : "";
  return {
    question: `Merge ${branch} @ ${sha.slice(0, 8)} into ${base}? Page: ${verdict}${checks}`,
    approve: red || !ALLOWING.has(verdict) ? "Merge anyway" : "Merge",
    reject: "Do not merge",
  };
}

// ------------------------------------------------------- hotfix base branch
// A /hotfix forks from and merges back into one of `branches.hotfixBases` (default: only
// `branches.base`), chosen per item by the user's answer to `wf.mjs base-question` and recorded
// in the item state as `base`. Every other item — and a hotfix with no `base` — uses
// `branches.base`. A `base` on another lane, or one the config does not offer, is never used.
export { configBase, hotfixBasesOf, allBasesOf, itemBaseProblem, itemBase } from "./config.mjs";
const safeConfig = (root) => {
  try {
    return loadConfig(root);
  } catch {
    return null;
  }
};
// The base of the active item of tree `root` (the configured base when none is active).
export function baseOf(root) {
  return itemBase(readState(root), safeConfig(root));
}

// The base question: asked by the /hotfix skill right after the kind, printed by `wf.mjs
// base-question <slug>`, rebuilt by answer-gate.mjs at answer time. Each label names one base.
export const BASE_QUESTION = "Which branch does this hotfix start from and merge back into?";
export function baseQuestionFor(cfg) {
  const def = configBase(cfg);
  const bases = hotfixBasesOf(cfg);
  const ordered = bases.includes(def) ? [def, ...bases.filter((b) => b !== def)] : bases;
  const options = ordered.map((b) => ({
    label: b === def ? `${b} (Recommended)` : b,
    description:
      b === def
        ? `Normal path: forks from ${b}, reaches prod with the next promotion.`
        : `Emergency: forks from ${b}, merges into ${b}, deploy right after. ${def} must receive ${b} afterwards.`,
    base: b,
  }));
  return { question: BASE_QUESTION, header: "Base", options };
}
// The base a label of the base question chooses, or null.
export function baseOfLabel(cfg, label) {
  return baseQuestionFor(cfg).options.find((o) => o.label === label)?.base ?? null;
}
// `base-question` leaves which item it asked for (`{ slug, session, at }`); the answer hook turns the
// answer into the choice (`{ slug, base, session, at }`) that `wf.mjs start --base` consumes. Both
// live in the MAIN checkout: the question is asked before the item's worktree exists.
export const baseAskedPath = (dir) => join(mainRoot(dir), ".claude", "state", "base-asked.json");
export const baseChoicePath = (dir) => join(mainRoot(dir), ".claude", "state", "base-choice.json");

export function specApprovalPath(root) {
  return join(stateDir(root), "spec-approval.json");
}

// ----------------------------------------------- fix branch-first-mainline
// An item runs on its own branch. The mainline — `development` or `main` — is
// for merges; working an item directly there takes the user's confirmation,
// recorded by answer-gate.mjs as the tree's mainline waiver and consumed by
// the `wf.mjs start` it was given for.
export const MAINLINE_BRANCHES = new Set(["development", "main"]);
export const isMainline = (branch) => MAINLINE_BRANCHES.has(branch);
// The item slug, as `wf.mjs start` accepts it.
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

// One file per tree, `{ slug, branch, session, at }`; a new approval
// overwrites the previous one. Only answer-gate.mjs writes it (guard-stage
// denies every tool), only `wf.mjs start` removes it.
export function mainlineWaiverPath(root) {
  return join(stateDir(root), "mainline-waiver.json");
}

// The question whose approve label records the waiver. `wf.mjs
// mainline-question` prints it and answer-gate.mjs rebuilds it from the
// current branch at answer time.
export function mainlineQuestionFor(slug, branch) {
  return {
    question: `Work item ${slug} directly on ${branch}, without a worktree?`,
    approve: `Work on ${branch}`,
    reject: "Create worktree",
  };
}

// Why the waiver of `slug` cannot be asked (or recorded) on `branch` with the
// tree's `state`; null = it can. Shared by `wf.mjs mainline-question` and
// answer-gate.mjs, so the question is never asked where the answer would not
// count.
export function mainlineQuestionRefusal(slug, branch, state) {
  if (!slug) return "usage: mainline-question <slug>";
  if (!SLUG_RE.test(slug)) return `the slug '${slug}' is not kebab-case (^[a-z0-9]+(-[a-z0-9]+)*$)`;
  if (!branch) return "no branch checked out here (detached HEAD) — there is no mainline to waive; check out a branch";
  if (!isMainline(branch)) return `'${branch}' is not the mainline (development/main) — there is nothing to waive here; start the item on this branch`;
  if (state && state.stage !== "done")
    return `an item is already active in this tree: "${state.item}" at stage '${state.stage}' — finish or abandon it first`;
  return null;
}

// Whether the test lock of tree `root` gates a call made from `cwd`. A stale
// item goes quiet only in ANOTHER tree: in the session's own tree, 12 idle
// hours must not turn the lock off. guard-stage, unlock-record and
// lock-restore share it — where the guard does not gate, nothing is recorded
// or restored.
export function lockApplies(state, root, cwd) {
  if (!state || !["implementation", "validation"].includes(state.stage) || !state.testLock) return false;
  const foreign = root !== findRoot(cwd);
  return !(foreign && !isLive({ ...state, session: undefined }));
}

// The unlock files are JSON arrays under .claude/state: unlocks.json (active
// unlocks, each bound to a session) and unlock-requests.json (the reason an
// agent gave before asking). A missing or broken file reads as empty.
export function readStateList(root, name) {
  try {
    const list = JSON.parse(readFileSync(join(stateDir(root), name), "utf8"));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
// Temp file + rename: a reader never sees a half-written list. An empty list
// removes the file.
export function writeStateList(root, name, list) {
  const file = join(stateDir(root), name);
  if (!list.length) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(stateDir(root), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(list, null, 2) + "\n");
  renameSync(tmp, file);
}

// Move the finished item into archive/ and clear current.json.
export function archiveState(root, state) {
  const dir = join(stateDir(root), "archive");
  mkdirSync(dir, { recursive: true });
  const name = `${state.created || todayISO()}-${state.slug || state.item || "item"}.json`;
  writeFileSync(join(dir, name), JSON.stringify(state, null, 2) + "\n");
  const cur = statePath(root);
  if (existsSync(cur)) renameSync(cur, join(dir, ".last-current.json"));
}

export function readPrefs(root) {
  const file = prefsPath(root);
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}
export function writePrefs(root, prefs) {
  mkdirSync(stateDir(root), { recursive: true });
  writeFileSync(prefsPath(root), JSON.stringify(prefs, null, 2) + "\n");
  return prefs;
}

export function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

// Classify a file path (absolute or relative) into: docs | test | src | other.
export function classifyPath(root, filePath) {
  if (!filePath) return "other";
  const abs = isAbsolute(filePath) ? filePath : resolve(root, filePath);
  let rel = relative(root, abs).split(sep).join("/");
  if (rel.startsWith("../") || rel === "") return "other"; // outside the repo

  if (rel.startsWith("docs/")) return "docs";

  // The Go fork (fix gate-runs-go-submodule): decided by its own rules.
  const fork = goFork(root);
  if (fork && (rel === fork.dir || rel.startsWith(`${fork.dir}/`))) {
    const inner = rel.slice(fork.dir.length + 1);
    if (rel === fork.dir || fork.nested.some((d) => inner === d || inner.startsWith(`${d}/`))) return "other";
    if (/_test\.go$/.test(inner) || /(^|\/)testdata\//.test(inner)) return "test";
    if (/^(cmd|pkg)\/.*\.go$/.test(inner)) return "src";
    return "other";
  }

  // Test files across every package + the e2e workspace.
  // Suffix form covers Jest/Vitest (`*.spec.ts`, `*.test.tsx`) and Nest's
  // dotless `*.e2e-spec.ts`.
  // `*.db-spec.ts` (feature pipeline-pl-1-33, PL-12): repository specs that run
  // against a real Postgres through `npm --prefix server run test:db`.
  // A package whose tests are `*.test.*` alone (packages.mjs > specFilesAreTests)
  // keeps a `.spec` file as source.
  const specIsTest = specFilesAreTests(packageDirOf(rel));
  if (/\.(spec|test|e2e-spec|db-spec)\.(ts|tsx|js|jsx|mjs|cjs)$/.test(rel) && (specIsTest || !/\.spec\.[^.]+$/.test(rel))) return "test";
  if (rel.startsWith("e2e/")) return "test";
  // Test-support code lives under src/ but exists to be written during the
  // TESTS stage: fixtures, mocks, render helpers, setup files. Classifying it
  // as "src" deadlocks the stage that is supposed to create it.
  // Exactly the classes AC-7 names — no more. Every entry added here widens
  // what may be written before the implementation stage, so a directory like
  // `src/testing/` (a plausible production module) must not be on the list.
  // Anchored to the package source roots, exactly as AC-7 words it ("under
  // `src/`"). Matching these names anywhere in the repo silently RE-classified
  // paths like `scripts/fixtures/seed.json` from always-writable "other" to
  // gated "test".
  // The package is read from the path alone (packages.mjs › packageDirOf): an
  // app, or any packages/<x> — registered or not, so an unregistered package's
  // src/ is still gated (fix hooks-package-contracts, fail closed).
  // The names are matched below src/ only: a package may itself be called
  // `fixtures` or `test-utils`.
  const pkg = packageDirOf(rel);
  const src = pkg ? `${pkg}/src` : null;
  const underSrc = src !== null && rel.startsWith(`${src}/`);
  const inSrc = underSrc ? rel.slice(src.length + 1) : "";
  if (underSrc && /(^|\/)(__tests__|__mocks__|test-utils|fixtures)\//.test(inSrc)) return "test";
  if (underSrc && /(^|\/)(setupTests|jest\.setup|vitest\.setup)\.[cm]?[jt]sx?$/.test(inSrc)) return "test";

  // Implementation source of each separate package: the dirs its registry
  // entry gates (packages.mjs › sourceDirsOf — src/ everywhere, plus a
  // public/ whose static pages are product, fix landing-in-registry). The
  // directory itself counts: `cp x server/src/` writes into gated ground, and
  // a bare `server/src` target used to classify as "other" and slip through.
  const gated = pkg ? sourceDirsOf(pkg).map((d) => `${pkg}/${d}`) : [];
  if (gated.some((d) => rel === d || rel.startsWith(`${d}/`))) return "src";

  return "other";
}

// ------------------------------------------------ prose of the summary page
// The summary page is rendered from the item doc (summary-published-decision):
// the agent writes prose into these sections and nowhere else. `wf finish` and
// `summary-facts` share these readers so "empty" means the same to both.

// Body of `## <title>` (or `###`), HTML comments stripped; null when absent.
export function docSection(doc, title) {
  if (!doc) return null;
  const esc = title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^#{2,3}\\s+${esc}\\s*$([\\s\\S]*?)(?=^#{2,3}\\s|$(?![\\s\\S]))`, "m");
  const m = doc.match(re);
  return m ? m[1].replace(/<!--[\s\S]*?-->/g, "").trim() : null;
}

// A template placeholder: `<…>` or `_(…)_` standing alone, or nothing.
export function isPlaceholder(text) {
  const t = (text ?? "").trim();
  return !t || /^<[^]*>$/.test(t) || /^_\([^]*\)_$/.test(t);
}

// Bullets of a section that carry real prose.
export function proseBullets(text) {
  if (!text) return [];
  return text
    .split("\n")
    .filter((l) => /^\s*[-*]\s+/.test(l))
    .map((l) => l.replace(/^\s*[-*]\s+/, "").trim())
    .filter((l) => !isPlaceholder(l));
}

// Value of a `**Label:**` line, or null when absent or a placeholder.
export function labeled(text, label) {
  const m = (text ?? "").match(new RegExp(`\\*\\*${label}:\\*\\*[ \\t]*(.*)$`, "m"));
  return m && !isPlaceholder(m[1]) ? m[1].trim() : null;
}

// `## In short` is a paragraph, not bullets (summary-short-on-top): the
// second thing the page shows, right after the decision. "Short" needs a
// ruler or it grows into three paragraphs on the first long run.
export const SUMMARY_MAX = 600;
// The summary page's fourth section (gate-convergence-v2 AC-14).
export const FINDINGS_SECTION = L("heading.findings");
export const SUMMARY_TOO_LONG = `## ${L("heading.inShort")} (max. ${SUMMARY_MAX} characters)`;

// The paragraph under `## In short`, lines joined by one space; null when the
// section is absent or holds only template placeholders. Placeholders are
// dropped line by line, like `proseBullets` does per bullet: the template's
// `<…>` sits on its own line, and prose written under it instead of over it
// used to publish a literal `<…>` (summary-placeholder-residual).
export function summaryText(doc) {
  const text = (docSection(doc, L("heading.inShort")) ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => !isPlaceholder(l))
    .join(" ");
  return text || null;
}

// What the page needs from the agent and the doc does not have — the reasons
// `finish` refuses a linked page. Labels are what the user reads in the refusal.
export function missingProse(doc) {
  const missing = [];
  const summary = summaryText(doc);
  if (!summary) missing.push(`## ${L("heading.inShort")}`);
  else if (summary.length > SUMMARY_MAX) missing.push(SUMMARY_TOO_LONG);
  if (!proseBullets(docSection(doc, L("heading.whatChanged"))).length) missing.push(`## ${L("heading.whatChanged")}`);
  // gate-convergence-v2 AC-15: the page explains what the gate found and
  // what comes next; the generated gate line alone does not.
  if (!proseBullets(docSection(doc, FINDINGS_SECTION)).length) missing.push(`## ${FINDINGS_SECTION}`);
  if (!proseBullets(docSection(doc, L("heading.preMortem"))).length) missing.push(`## ${L("heading.preMortem")}`);
  if (!labeled(docSection(doc, L("heading.rollback")), L("label.signal"))) missing.push(`**${L("label.signal")}:** in ## ${L("heading.rollback")}`);
  return missing;
}

// A guard's decision is final: the hook ends with exit 0 once the decision
// reached Claude Code (exitAfterFlush). It never returns to the guard — while
// the decision is still on its way this throws, so no later check of the guard
// runs and no second decision is printed; the throw is swallowed while the
// process ends.
function decided() {
  exitAfterFlush(0);
  throw new Error("hook decision made: ending");
}

// Emit a PreToolUse deny decision and exit 0 (JSON form, not exit-2, to avoid
// the known halt-instead-of-continue behaviour of exit-2 blocks).
export function deny(reason) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: reason,
      },
    })
  );
  decided();
}

// Emit a PreToolUse allow decision and exit 0: the call runs without going
// through the permission prompt. Only for a call the pipeline itself vouches
// for — everything else leaves through allow(), which decides nothing.
export function permit(reason) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
        permissionDecisionReason: reason,
      },
    })
  );
  decided();
}

// Every file that was ever unlocked for this item (unlock-history.jsonl, one
// JSON line per recorded test-owner edit). Unlike unlocks.json it is not bound
// to a session: a resumed session gets a new id, and the edit still happened.
export function unlockedFiles(root) {
  const files = new Set();
  let text = "";
  try {
    text = readFileSync(join(stateDir(root), "unlock-history.jsonl"), "utf8");
  } catch {
    return files;
  }
  for (const line of text.split("\n")) {
    try {
      const file = JSON.parse(line)?.file;
      if (typeof file === "string" && file) files.add(file);
    } catch {
      /* a broken or empty line unlocks nothing */
    }
  }
  return files;
}

// Allow: no output needed, default is to permit the tool call.
export function allow() {
  decided();
}

// ------------------------------------------------ protected version (AC-44)
// What a locked test must look like. One rule, for every locked file: its
// protected version is the last content the test-owner wrote (kept in
// protected-tests.json by unlock-record.mjs), and the restore reference while
// the owner never touched it. The restore reference is `testLock.restoreRef`
// — the tree photographed when `implementation` was entered again — and the
// original photograph (`testLock.snapshot`, which the weakened-test comparison
// keeps using) for a lock entered once. Nothing here reads a session id or the
// active unlocks.
export const PROTECTED_TESTS = "protected-tests.json";

function gitOut(root, args, input) {
  const r = spawnSync("git", args, { cwd: root, input, maxBuffer: 256 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
}

// file → blob sha of what is on disk, with the filters the photograph used;
// null for a path that cannot be read as a file (missing, a directory, no
// permission). One git call for all; when a path breaks it, each is hashed
// alone, so one bad path never hides the others.
function diskBlobs(root, files) {
  const out = new Map(files.map((f) => [f, null]));
  if (!files.length) return out;
  const all = gitOut(root, ["hash-object", "--stdin-paths"], files.join("\n") + "\n");
  const shas = all === null ? [] : all.toString("utf8").split("\n").filter(Boolean);
  if (shas.length === files.length) files.forEach((f, i) => out.set(f, shas[i]));
  else
    for (const f of files) {
      const one = gitOut(root, ["hash-object", "--", f]);
      out.set(f, one === null ? null : one.toString("utf8").trim() || null);
    }
  return out;
}

// file → { file, sha, content (base64), at, via }: the versions the hooks
// recorded. Only they write the file (guard-stage denies every tool).
export function protectedVersions(root) {
  const map = new Map();
  for (const e of readStateList(root, PROTECTED_TESTS))
    if (typeof e?.file === "string" && typeof e.sha === "string" && typeof e.content === "string") map.set(e.file, e);
  return map;
}

// Make what is on disk now the protected version of `file`. False when the
// file cannot be read.
export function protectVersion(root, file, via) {
  let content;
  try {
    content = readFileSync(join(root, file));
  } catch {
    return false;
  }
  const sha = diskBlobs(root, [file]).get(file);
  if (!sha) return false;
  const entry = { file, sha, content: content.toString("base64"), at: new Date().toISOString(), via };
  const list = readStateList(root, PROTECTED_TESTS);
  if (via === "append") {
    // An append keeps the owner version it extends: the previous test-owner
    // blob, or the owner an earlier append already carried.
    const prev = list.find((e) => e?.file === file);
    if (prev?.via === "test-owner" && typeof prev.sha === "string") entry.owner = prev.sha;
    else if (prev?.via === "append" && /^[0-9a-f]{40}$/.test(prev.owner)) entry.owner = prev.owner;
  }
  writeStateList(root, PROTECTED_TESTS, [...list.filter((e) => e?.file !== file), entry]);
  return true;
}

// ------------------------------------------------ lock appends (test-redundancy-reduce AC-17..AC-19)
// A locked test (or a harness in test-utils/) may still receive an append-only
// edit from these agents: guard-stage approves it and writes one line
// `{ file, agent, sha, at }` to lock-appends.jsonl; unlock-record then protects
// the version on disk only when its content has a recorded sha.
export const LOCK_APPENDS = "lock-appends.jsonl";
export const APPEND_AGENTS = new Set(["implementer-deep", "implementer"]);

export const contentSha = (content) => createHash("sha256").update(content).digest("hex");

// Every line of lock-appends.jsonl that reads; an unreadable one is ignored.
export function readLockAppends(root) {
  let text = "";
  try {
    text = readFileSync(join(stateDir(root), LOCK_APPENDS), "utf8");
  } catch {
    return [];
  }
  const out = [];
  for (const line of text.split("\n")) {
    try {
      const e = JSON.parse(line);
      if (e && typeof e.file === "string" && e.file && typeof e.sha === "string") out.push(e);
    } catch {
      /* a broken or empty line records nothing */
    }
  }
  return out;
}

export function recordLockAppend(root, file, agent, content) {
  mkdirSync(stateDir(root), { recursive: true });
  appendFileSync(
    join(stateDir(root), LOCK_APPENDS),
    JSON.stringify({ file, agent, sha: contentSha(content), at: new Date().toISOString() }) + "\n"
  );
}

// Fix a1-a2-follow-ups (AC-3): the tests the spec retires — top-level bullets
// `- **Remove** `<path>` — <reason>` of `## Rules` (separator `—` or `-`)
// whose reason has a non-blank character, among the lines the approved spec
// shows (`visibleRegrasLines`: code and HTML comments blank; none at all when
// that cannot be told from the fingerprinted text). One entry per bullet, the
// path exactly as written: nothing is normalised, so `./a`, a glob or a
// directory never equals a locked path.
const REMOVE_BULLET = /^-[ \t]+\*\*Remove\*\*[ \t]+`([^`]+)`[ \t]*(?:—|-)(.*)$/;
export function specRemovals(doc) {
  const out = [];
  for (const line of visibleRegrasLines(doc) ?? []) {
    const m = REMOVE_BULLET.exec(line);
    if (m && /\S/.test(m[2])) out.push({ path: m[1], reason: m[2].trim() });
  }
  return out;
}

// The locked tests the approved spec retires (AC-3) — path → reason of each
// `specRemovals` entry that is in `testLock.files`, while the doc's rows
// fingerprint is still the one the user approved; a path listed twice keeps
// its first reason. No approval, no doc, or a doc changed since: none. The one
// decision both readers share: `restoreLocked` leaves such a test deleted, and
// `gate-diff weakened` counts its deletion justified by the spec.
// Gate round 2: what `## Rules` shows depends on one thing the fingerprint
// does not hold (`visibleRegrasLines`: whether text sits between the two
// sections), so a removal counts only when `wf.mjs stage tests` also read it
// as the approval entered the state (`specApprovedRemovals`) — an edit after
// the approval can switch a removal off, never on. A state written before
// that record holds none: the doc alone decides, as it did then.
export function removedBySpec(root, state) {
  const approved = state?.specApproved?.fingerprint;
  const rel = state?.artifacts?.doc;
  const locked = Array.isArray(state?.testLock?.files) ? state.testLock.files : [];
  if (!approved || typeof rel !== "string" || !rel) return new Map();
  let doc;
  try {
    doc = readFileSync(join(root, rel), "utf8");
  } catch {
    return new Map();
  }
  if (rowsFingerprint(doc) !== approved) return new Map();
  const recorded = state.specApprovedRemovals;
  const read = specRemovals(doc).filter((r) => !Array.isArray(recorded) || recorded.includes(r.path));
  const removed = new Map();
  for (const r of read) if (locked.includes(r.path) && !removed.has(r.path)) removed.set(r.path, r.reason);
  return removed;
}

// Put every locked test back to its protected version. Returns
// { restored, failed } (repo-relative paths), or null when the lock has no
// reference to restore from. Each file is judged alone and logged in
// test-lock.log; nothing that goes wrong with one stops the next. The one
// exception: a locked test ABSENT from disk that the approved spec retires
// (removedBySpec) stays absent — a changed one still comes back.
export function restoreLocked(root, state, tool = "Bash") {
  const ref = state?.testLock?.restoreRef ?? state?.testLock?.snapshot;
  if (!ref) return null;
  const tree = gitOut(root, ["ls-tree", "-r", "-z", ref]);
  if (tree === null) return null;
  const blobs = new Map();
  for (const entry of tree.toString("utf8").split("\0")) {
    const m = /^\d+ blob ([0-9a-f]+)\t(.*)$/s.exec(entry);
    if (m) blobs.set(m[2], m[1]);
  }
  const files = state.testLock.files ?? [];
  let versions = protectedVersions(root);
  // AC-44.q: an OLD item — its lock has no restore reference — whose
  // test-owner edits predate the protected versions (the history names the
  // file, nothing holds its content): what is on disk is adopted once, instead
  // of undoing an edit made on purpose. Only there. After a rewind the history
  // still names every file the owner ever edited while the versions are gone:
  // those files go back to the reference photographed at re-entry (AC-44.p).
  let adopted = false;
  if (!state.testLock.restoreRef)
    for (const f of unlockedFiles(root)) if (files.includes(f) && !versions.has(f) && protectVersion(root, f, "history")) adopted = true;
  if (adopted) versions = protectedVersions(root);
  // AC-44.r: a file with a pending unlock request is left alone for this
  // pass. The test-owner may have just written it, and unlock-record has not
  // recorded that yet — restoring now would undo the owner's edit and record
  // the reverted content as the protected version.
  // Only while the file was written after its request and under 10 s ago; a request left pending keeps nothing changed.
  const fresh = (r) => {
    try {
      const m = statSync(join(root, r.file)).mtimeMs;
      return m >= Date.parse(r.at) - 1000 && Date.now() - m < 10_000;
    } catch {
      return false;
    }
  };
  const pending = new Set(readStateList(root, "unlock-requests.json").filter((r) => r?.file && fresh(r)).map((r) => r.file));
  // Only files with a version to go back to: a test written after the
  // reference, and never edited by the owner, has none.
  const locked = files.filter((f) => !pending.has(f) && (versions.has(f) || blobs.has(f)));
  const now = diskBlobs(
    root,
    locked.filter((f) => existsSync(join(root, f)))
  );

  const removed = removedBySpec(root, state);

  const restored = [];
  const failed = [];
  for (const file of locked) {
    const version = versions.get(file);
    const have = now.get(file) ?? null;
    if (have === (version?.sha ?? blobs.get(file))) continue;
    if (removed.has(file) && !existsSync(join(root, file))) continue;
    // AC-44.m: no exception for content that equals what `development` holds —
    // `git checkout development -- <test>` produces exactly that, and would
    // swap the item's tests for the old ones.
    let ok = false;
    try {
      const content = version ? Buffer.from(version.content, "base64") : gitOut(root, ["cat-file", "blob", blobs.get(file)]);
      if (content !== null) {
        mkdirSync(dirname(join(root, file)), { recursive: true });
        writeFileSync(join(root, file), content);
        ok = true;
      }
    } catch {
      ok = false;
    }
    (ok ? restored : failed).push(file);
    try {
      mkdirSync(stateDir(root), { recursive: true });
      appendFileSync(
        join(stateDir(root), "test-lock.log"),
        JSON.stringify({ file, at: new Date().toISOString(), tool, stage: state.stage, restored: ok }) + "\n"
      );
    } catch {
      /* logging never decides the outcome */
    }
  }
  return { restored, failed };
}
