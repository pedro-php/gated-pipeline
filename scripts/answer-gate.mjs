#!/usr/bin/env node
// PostToolUse hook of AskUserQuestion (feature pipeline-examples-autonomy).
// Records the four decisions that belong to the USER, from the answer Claude
// Code hands over in `tool_response.answers` (question text → chosen label):
//
//   wf.mjs spec-question                 → .claude/state/spec-approval.json (this tree)
//   wf.mjs plan-question (a /retire)     → .claude/state/spec-approval.json (this tree)
//   wf.mjs merge-question                → <main checkout>/.claude/state/approvals/<branch>.json
//   wf.mjs mainline-question <slug>      → .claude/state/mainline-waiver.json (this tree)
//   wf.mjs base-question <slug> (hotfix) → <main checkout>/.claude/state/base-choice.json
//   heavy-slot.mjs config-question       → <git-common-dir>/gated-heavy/config.json
//
// Each pair is judged alone. The expected question is REBUILT here, now — the
// spec's from the active item of the cwd tree, the merge's from the branch the
// text names (its HEAD and page verdict as they are), the mainline waiver's
// from the slug it names and the branch checked out now, the config's from
// the key and value it names — and the answer is recorded only when the text is
// identical and the answer is identical to the approve label. A new approval
// overwrites the previous one. A subagent's question records nothing.
//
// Never blocks and prints nothing: exit 0 whatever happens. guard-stage denies
// every tool write into the files this hook writes, and every Bash command
// that names this hook.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  readHookInput,
  findRoot,
  readState,
  specQuestionFor,
  specQuestionRefusal,
  mergeQuestionFor,
  mainlineQuestionFor,
  mainlineQuestionRefusal,
  mainlineWaiverPath,
  specApprovalPath,
  ALLOWING,
  BASE_QUESTION,
  baseOfLabel,
  baseAskedPath,
  baseChoicePath,
  configBase,
} from "./state.mjs";
import { loadConfig } from "./config.mjs";
import { interfaceFingerprint, rowsFingerprint } from "./spec-rows.mjs";
import { screensFingerprint } from "./screens.mjs";
import { approvalPath, branchBase, pageDecision, readChecksRefusal } from "./merge-approved.mjs";
import { exitAfterFlush } from "./exit-after-flush.mjs";
import { interviewRefusal, isApprovalQuestion, questionsPath, withStateLock } from "./interview.mjs";

// Temp file + rename: a reader never sees half an approval.
function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n");
  renameSync(tmp, file);
}

const asked = (expected, question, answer) => question === expected.question && answer === expected.approve;

function approveSpec(cwd, session, question, answer) {
  const root = findRoot(cwd);
  const state = readState(root);
  const rel = state?.artifacts?.doc;
  const doc = rel && existsSync(join(root, rel)) ? readFileSync(join(root, rel), "utf8") : null;
  if (specQuestionRefusal(state, doc, root)) return;
  // specs-ask-many-questions AC-14: a marked item is approved only where the interview lock would
  // print the question now; an unreadable state counts as a refusal.
  if (state.interview === 1 && interviewRefusal(state, doc, root) !== null) return;
  if (!asked(specQuestionFor(state, doc, root), question, answer)) return;
  const screens = screensFingerprint(root, doc);
  writeJson(specApprovalPath(root), {
    slug: state.slug,
    fingerprint: rowsFingerprint(doc),
    interface: interfaceFingerprint(doc),
    ...(screens ? { screens } : {}),
    at: new Date().toISOString(),
    // For the trail only: never compared with the item's session.
    session,
  });
}

// retire-lane-llm-speedup AC-11: the plan of a /retire in `specs`. The question is rebuilt now from
// the active item (retire.mjs builders, shared with `wf.mjs plan-question`) and
// the refusal of the question applies here too: what `wf` would not ask records nothing.
function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

async function approveRetire(cwd, session, question, answer) {
  if (!/^Approve the retirement plan of /.test(question)) return;
  const root = findRoot(cwd);
  const state = readState(root);
  if (state?.type !== "retire" || state.stage !== "specs") return;
  const rel = state.artifacts?.doc;
  const doc = rel && existsSync(join(root, rel)) ? readFileSync(join(root, rel), "utf8") : null;
  const R = await import("./retire.mjs");
  if (R.planQuestionRefusal(state, doc, { root })) return;
  // The plan question is the only one of a retire: a marked item is approved only where the
  // interview lock would print it now.
  if (state.interview === 1 && interviewRefusal(state, doc, root) !== null) return;
  if (!asked(R.planQuestionFor(state, doc, root), question, answer)) return;
  writeJson(specApprovalPath(root), {
    slug: state.slug,
    fingerprint: rowsFingerprint(doc),
    interface: interfaceFingerprint(doc),
    at: new Date().toISOString(),
    session,
  });
}

const MERGE_QUESTION =/^Merge (\S+) @ [0-9a-f]{8} into (\S+)\? Page: /;
const CHECKS_SHOWN = / · red checks \(\S+ @ ([0-9a-f]{8})\): (.+)$/;

function approveMerge(cwd, question, answer) {
  const branch = MERGE_QUESTION.exec(question)?.[1];
  if (!branch || branch === "development" || branch === "main") return;
  // The base is rebuilt from the item's own state, never read from the text: a question that names
  // another base than the item's does not match. An item whose base it may not have records nothing.
  const target = branchBase(cwd, branch);
  if (target.problem) return;
  // `refs/heads/`, not the bare name: git resolves a same-named tag first, and
  // the approval must record the branch head the user was shown.
  const r = spawnSync("git", ["rev-parse", "--verify", "-q", `refs/heads/${branch}^{commit}`], { cwd, encoding: "utf8" });
  const sha = r.status === 0 ? r.stdout.trim() : "";
  if (!sha) return;
  const decision = pageDecision(cwd, branch);
  const verdict = decision ?? "unavailable";
  // A question that cites red checks (merge-approved-checks-first AC-4) is rebuilt from what it shows.
  const shown = CHECKS_SHOWN.exec(question);
  const shownRefusal = shown ? { dev: shown[1], red: shown[2].split(" · ") } : null;
  if (!asked(mergeQuestionFor(branch, sha, verdict, shownRefusal, target.base), question, answer)) return;
  // The override of the checks is stored only when the record now is the one the question showed.
  const current = shownRefusal ? readChecksRefusal(cwd, branch, sha) : null;
  const sameRecord =
    current !== null &&
    current.dev.slice(0, 8) === shownRefusal.dev &&
    current.red.length === shownRefusal.red.length &&
    current.red.every((l, i) => l === shownRefusal.red[i]);
  // Stored in the MAIN checkout (approvalPath resolves it from any worktree):
  // merge-approved and the merge guard run there.
  writeJson(approvalPath(cwd, branch), {
    branch,
    sha,
    // Only a base other than the configured one is written (absent = branches.base).
    ...(target.base !== configBase(target.cfg) ? { base: target.base } : {}),
    decision,
    // The item's published pages (wf page), deleted by the agent once merge-approved merged it: the
    // approval keeps them for a merge run after the item's worktree is gone.
    ...(target.pages ? { pages: target.pages } : {}),
    ...(sameRecord ? { checksOverride: { dev: current.dev, red: current.red } } : {}),
    // No allowing verdict was shown: the user's "anyway" is the override.
    override: ALLOWING.has(verdict) ? null : decision ? `approved in the question despite ${decision}` : "approved in the question with the page unavailable",
    at: new Date().toISOString(),
    via: "question",
  });
}

// Fix branch-first-mainline AC-3: the user's confirmation that item <slug>
// runs directly on the mainline. The question is rebuilt from the slug its
// text names and the branch checked out NOW; it counts only where
// `wf.mjs mainline-question` would ask it (on the mainline, no active item).
// Recorded with the answering session (R-3: the waiver is bound to it).
const MAINLINE_QUESTION = /^Work item (\S+) directly on (\S+), without a worktree\?$/;

function approveMainline(cwd, session, question, answer) {
  const slug = MAINLINE_QUESTION.exec(question)?.[1];
  if (!slug || !session) return;
  const root = findRoot(cwd);
  const r = spawnSync("git", ["branch", "--show-current"], { cwd, encoding: "utf8" });
  const branch = r.status === 0 ? r.stdout.trim() : "";
  if (mainlineQuestionRefusal(slug, branch, readState(root))) return;
  if (!asked(mainlineQuestionFor(slug, branch), question, answer)) return;
  writeJson(mainlineWaiverPath(root), { slug, branch, session, at: new Date().toISOString() });
}

// The base of a /hotfix: which branch it forks from and merges back into. Only the exact base
// question, answered in the session `wf.mjs base-question <slug>` asked it for, with a label the
// config offers now; the choice names that slug, and `wf.mjs start --base` consumes it.
function readJsonObject(file) {
  const v = readJson(file);
  return v && typeof v === "object" && !Array.isArray(v) ? v : null;
}
function approveBase(cwd, session, question, answer) {
  if (question !== BASE_QUESTION || !session) return;
  const asked = readJsonObject(baseAskedPath(cwd));
  if (!asked || asked.session !== session || typeof asked.slug !== "string" || !asked.slug) return;
  const base = baseOfLabel(loadConfig(findRoot(cwd)), answer);
  if (!base) return;
  writeJson(baseChoicePath(cwd), { slug: asked.slug, base, session, at: new Date().toISOString() });
}

async function approveConfig(cwd, question, answer) {
  const { parseConfigQuestion, configQuestion, writeConfigKey } = await import("./heavy-slot.mjs");
  const parsed = parseConfigQuestion(question);
  if (!parsed) return;
  // configQuestion throws on an unknown key or a value out of range, and
  // reads the current value now: a question built for another state of the
  // file does not match.
  if (!asked(configQuestion(parsed.key, parsed.value, { root: cwd }), question, answer)) return;
  writeConfigKey(parsed.key, parsed.value, { root: cwd });
}

// specs-ask-many-questions AC-3/AC-4: the answered questions of the main agent in the specs stage of
// a marked item become Q-n in questions.json (one lock, ids contiguous across calls, R-2).
const ANSWER_CUT = 500;

function recordQuestions(cwd, answers) {
  const root = findRoot(cwd);
  const state = readState(root);
  if (!state || state.interview !== 1 || state.stage !== "specs") return;
  const fresh = [];
  for (const [question, raw] of Object.entries(answers)) {
    // The retired scope question is still an approval-type one: never recorded, never approves.
    if (question.trim() === "" || isApprovalQuestion(question, state) || /^Approve the retirement scope of /.test(question)) continue;
    const answer = Array.isArray(raw) ? raw.filter((a) => typeof a === "string").join(", ") : raw;
    if (typeof answer !== "string" || answer === "") continue;
    fresh.push({ question, answer: answer.slice(0, ANSWER_CUT) });
  }
  if (!fresh.length) return;
  const file = questionsPath(root);
  mkdirSync(dirname(file), { recursive: true });
  withStateLock(file, () => {
    // Another slug/startToken, an unreadable or malformed file: start over (R-6, AC-13).
    let questions = [];
    const current = readJson(file);
    if (
      current &&
      Array.isArray(current.questions) &&
      current.slug === state.slug &&
      (current.startToken ?? null) === (state.startToken ?? null)
    )
      questions = current.questions;
    const at = new Date().toISOString();
    for (const f of fresh) questions.push({ id: `Q-${questions.length + 1}`, question: f.question, answer: f.answer, at });
    writeJson(file, { slug: state.slug, startToken: state.startToken ?? null, questions });
  });
}

async function main() {
  const input = readHookInput();
  if (input.tool_name !== "AskUserQuestion" || input.agent_type !== undefined) return;
  const answers = input.tool_response?.answers;
  if (!answers || typeof answers !== "object" || Array.isArray(answers)) return;
  const cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd();
  try {
    recordQuestions(cwd, answers);
  } catch {
    /* recording never fails the tool call */
  }
  const session = typeof input.session_id === "string" && input.session_id ? input.session_id : null;
  for (const [question, answer] of Object.entries(answers)) {
    if (typeof answer !== "string") continue;
    // One question failing to record must not take the others with it.
    for (const record of [
      () => approveSpec(cwd, session, question, answer),
      () => approveRetire(cwd, session, question, answer),
      () => approveMerge(cwd, question, answer),
      () => approveMainline(cwd, session, question, answer),
      () => approveBase(cwd, session, question, answer),
      () => approveConfig(cwd, question, answer),
    ]) {
      try {
        await record();
      } catch {
        /* recording never fails the tool call */
      }
    }
  }
}

try {
  await main();
} catch {
  /* fail closed: nothing recorded */
}
exitAfterFlush(0);
