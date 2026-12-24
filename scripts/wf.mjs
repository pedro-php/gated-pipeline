#!/usr/bin/env node
// wf — gated-pipeline workflow state CLI. Skills call this to manage pipeline state
// deterministically (cheaper and safer than hand-editing JSON).
//
//   node .claude/hooks/wf.mjs start <slug> <feature|fix>
//   node .claude/hooks/wf.mjs start <slug> hotfix <incident|small>
//      (refused on development/main or a detached HEAD unless the tree holds the
//       user's mainline waiver for <slug>, of this session — fix branch-first-mainline)
//   node .claude/hooks/wf.mjs start <slug> hotfix <incident|small> --base <branch>
//      (the base the user chose in the question `base-question` prints; asked only when
//       branches.hotfixBases offers more than one branch)
//   node .claude/hooks/wf.mjs mainline-question <slug> # the question that waives the item worktree (mainline only)
//   node .claude/hooks/wf.mjs base-question <slug>     # /hotfix: the question that picks its base branch
//   node .claude/hooks/wf.mjs page <spec|plan|summary> <url>  # record a published page's link in the item state (not the doc: pages are deleted after the merge)
//   node .claude/hooks/wf.mjs screens [<file.html>]   # specs only: hand over the drawings of the doc's Screens section; no file: how to draw them
//   node .claude/hooks/wf.mjs spec-question           # the question that approves the spec (specs only)
//   node .claude/hooks/wf.mjs merge-question [<branch>]  # the question that approves the merge
//   node .claude/hooks/wf.mjs tier                     # full|reduced from the diff's risk paths
//   node .claude/hooks/wf.mjs model <role> <model-id> [--effort <e>]  # record the concrete model an agent ran on + its effort (pinned roles require --effort)
//   node .claude/hooks/wf.mjs lots <implementer|test-writer> <plan.json>  # record the run-split plan (tests: test-writer; implementation: implementer)
//   node .claude/hooks/wf.mjs unlock-request <file> "<why>"  # why the test-owner must change a locked test
//   node .claude/hooks/wf.mjs test-lock <file>         # relock a test the test-owner unlocked
//   node .claude/hooks/wf.mjs stage <specs|tests|implementation|validation|docs>
//   node .claude/hooks/wf.mjs stage <earlier stage> --rewind "<reason>"   # going back is recorded
//   node .claude/hooks/wf.mjs get
//   node .claude/hooks/wf.mjs protocol [<id>]     # one slice of the protocol, plain text; no id: the list
//   node .claude/hooks/wf.mjs await <question>    # hand back to the user — specs only
//   node .claude/hooks/wf.mjs bail "<reason>"     # end the run from above: straight to docs, page says DO NOT MERGE
//   node .claude/hooks/wf.mjs round premutate     # gate-convergence-v2 AC-2: prove the fix before the round
//   node .claude/hooks/wf.mjs round start         # begin a gate round: count + photograph; refuses past the cap
//   node .claude/hooks/wf.mjs round start --survivors "<reason>"  # AC-4: waive premutate survivors to open
//   node .claude/hooks/wf.mjs round get
//   node .claude/hooks/wf.mjs sync                # merge development into the item (sync.mjs): the lock accepts what only development changed
//   node .claude/hooks/wf.mjs pref-get <key>
//   node .claude/hooks/wf.mjs pref-set <key> <value>
//   node .claude/hooks/wf.mjs finish        # stage=done + archive (needs the published summary link and a clean OKF bundle)
//   node .claude/hooks/wf.mjs finish --no-summary "<reason>"          # finish without the summary page
//   node .claude/hooks/wf.mjs finish --no-okf "<reason>"              # finish over a broken OKF bundle (never over pii-suspect, nor when okf-check cannot run)
//   node .claude/hooks/wf.mjs abandon       # archive unfinished (only with user approval)
//
// OKF (feature pipeline-writes-okf), only in a repository whose docs/ has an
// index.md: `start` seeds the item doc from docs/templates/<type>.md
// (okf-seed.mjs, never over an existing file); `stage docs` runs
// `scripts/okf-migrate.mjs --root docs --stamp` and reports it as `okfStamp`;
// `spec-question` refuses a doc the validator's structure mode flags with a
// SPEC_BLOCKING_RULES rule; `finish` refuses while the full OKF state
// (okf-check.mjs › okfStatus) has a problem.
//
// Token diet (feature token-diet): `start`, `stage`, `model`, `mode` and
// `await` reply with ONE JSON line whose test lock carries `fileCount`
// instead of `files` (`--full`: the whole state, indented, as before); `start`
// and an accepted `stage` add `protocol` — the slices of the stage they enter
// (protocol-slices.mjs). `model <lens>` appends a run to the lens ledger
// (gate-stats.mjs), `round start` of round 1 decides the lens fold once
// (`gate.fold`), and `finish` / `abandon` delete the round FACTS files.
//
// The root is the tree the CALLER is in (cwd), which is the same tree the Stop
// gate reads from its payload cwd. If this script's own tree differs from the
// cwd's tree, writing either one would leave the gate reading the other — so
// `wf` refuses, prints both paths, and exits 1 instead of silently picking.
// Run the copy that lives under the tree you are editing. Every response
// echoes `root`, so a split is visible rather than silent.

import { cli as gcli, cliShort as gcliShort } from "./plugin-root.mjs";
import { engineScript, engineCommand, VENDORED, scriptPath, agentType, bareAgent, PROTOCOL_DIR, templatePath, pluginVersion, sessionMarkerPath, okfEnabled, okfMigrateScript, okfMigrateCli } from "./plugin-root.mjs";
import { readFileSync, readdirSync, existsSync, mkdirSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  ownRoot,
  findRoot,
  readState,
  writeState,
  archiveState,
  readPrefs,
  writePrefs,
  todayISO,
  stamp,
  missingProse,
  docSection,
  classifyPath,
  readStateList,
  writeStateList,
  PROTECTED_TESTS,
  protectVersion,
  STAGES,
  capFor,
  isLegacy,
  pageUrl,
  pageMissing,
  pageKindsOf,
  isPageUrl,
  specQuestionFor,
  specQuestionRefusal,
  mergeQuestionFor,
  mainlineQuestionFor,
  mainlineQuestionRefusal,
  mainlineWaiverPath,
  isMainline,
  baseQuestionFor,
  baseAskedPath,
  baseChoicePath,
  hotfixBasesOf,
  configBase,
  baseOf,
  examplesText,
  specApprovalPath,
  specRemovals,
  mainRoot,
  stateDir,
} from "./state.mjs";
import { checkEnv, prepareEnv, STALE } from "./worktree-env.mjs";
import { forkGit } from "./risk-paths.mjs";
import { goFork } from "./packages.mjs";
import { spawnSync } from "node:child_process";
import { RETIRE_SKELETON, interviewRefusal, interviewReport, readInterviewState } from "./interview.mjs";
import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { rowsFingerprint, interfaceFingerprint, checkExamples, checkRows, runnerProblems } from "./spec-rows.mjs";
import { SCREENS_FILE, saveScreens, screensHold, screensNote, screensProblem } from "./screens.mjs";
import { exitAfterFlush } from "./exit-after-flush.mjs";
import { RECIPIENT_RE, clearAllSent, clearSent, dedupe, readSent, sha256, writeSent } from "./protocol-sent.mjs";
import { validateLots, cleanLots, specIdsOf, LOT_ROLES, LOT_STAGE } from "./lots.mjs";
import { substituiProblems } from "./test-weight.mjs";
import { L, locale, reEsc } from "./locale.mjs";

// feature token-diet AC-21: these commands reply with one lean JSON line;
// `--full`, anywhere after the command, asks for today's whole state instead.
const LEAN = new Set(["start", "stage", "model", "mode", "await"]);
// token-cut AC-13/AC-15: `--recipient <key>` as the FIRST argument names who the
// reply is for (bash-output-filter:recipient); without it every reply is today's.
let rawArgs = process.argv.slice(2);
let RECIPIENT = null;
if (rawArgs[0] === "--recipient" || rawArgs[0]?.startsWith("--recipient=")) {
  const v = rawArgs[0] === "--recipient" ? rawArgs[1] : undefined;
  if (v === undefined || !RECIPIENT_RE.test(v)) {
    process.stderr.write("wf: --recipient needs a value like main-<id>, agent-<id> or anon-<n> (^(main|agent|anon)-[A-Za-z0-9_-]{1,128}$): --recipient <key> <command>\n");
    await exitAfterFlush(1);
  }
  RECIPIENT = v;
  rawArgs = rawArgs.slice(2);
}
const FULL = LEAN.has(rawArgs[0]) && rawArgs.includes("--full");
const args = FULL ? rawArgs.filter((x) => x !== "--full") : rawArgs;
const [cmd, a, b, c] = args;
// `--flag "<reason>"` pairs after the positional arguments (stage escapes).
const argvRest = args.slice(1);
function flagValue(name) {
  const i = argvRest.indexOf(name);
  if (i === -1) return null;
  const v = argvRest[i + 1];
  if (!v || v.startsWith("--")) fail(`${name} needs a reason: ${name} "<reason>"`);
  return v;
}

// The Stop gate reads the state of the tree the SESSION is in (its payload
// cwd). If this script lives in a different tree than the cwd it was invoked
// from, writing either one is wrong: pick the cwd and the worktree's own hooks
// never see it; pick the script and the session's gate never sees it. Both
// freeze the pipeline silently, which is the bug this file exists to fix — so
// refuse, name both paths, and let the caller resolve it.
// Only a vendored copy can live in another tree than the cwd: the plugin's
// scripts belong to no project and serve the tree of the cwd.
const cwdRoot = findRoot(process.cwd());
const selfRoot = VENDORED ? ownRoot() : cwdRoot;
if (cwdRoot !== selfRoot) {
  process.stderr.write(
    `wf: root mismatch — this script lives in ${selfRoot} but the cwd resolves to ${cwdRoot}.\n` +
      `    Writing either would leave the Stop gate reading the other. cd into the tree you mean,\n` +
      `    or run that tree's own .claude/hooks/wf.mjs.\n`
  );
  await exitAfterFlush(1);
}
const root = cwdRoot;

const DOC_DIR = { feature: "features", fix: "fixes", hotfix: "hotfixes", retire: "retires" };

// gate-convergence-v2 AC-10: what `round retry` accepts as config or
// environment. Everything else outside docs/ is a fix. Suffixes only after a
// dot (round 2: `DockerfileGenerator.ts`, `compose-schema.yaml`, `.envelope.ts`
// passed as config).
const RETRY_CONFIG =
  /(^|\/)(package(-lock)?\.json|stryker\.config\.[cm]?js|jest\.config\.[cm]?[jt]s|vitest[\w.-]*\.config\.[cm]?[jt]s|\.env(\.[\w-]+)?|(docker-)?compose(\.[\w-]+)*\.ya?ml|Dockerfile(\.[\w-]+)?)$/;

// gate-convergence-v2 AC-3: the /hotfix lane runs its own one-judge gate and
// needs no proof. A stored testScope `none` exempts nothing: the scope is gone.
function premutateExempt(state) {
  return state.type === "hotfix";
}

// fix heavy-queue-hotfix-priority-preempt: the exit of a heavy step preempted
// by a hotfix (heavy-slot.mjs HEAVY_PREEMPTED_EXIT, EX_TEMPFAIL) — kept here
// so the commands that never touch the queue do not load heavy-slot.mjs.
const HEAVY_PREEMPTED = 75;
// AC-16: the refusals for a missing or old proof name the case of a preempted
// premutate, so the agent re-runs it instead of spending `round retry`.
const PREEMPTED_HINT =
  " (a `round premutate` that exited 75 was preempted by a hotfix and recorded nothing: run the same command again — no round is spent, never `round retry`)";

// Who fixes if round `round` fails: the implementer-deep agent — the
// implementer's instructions at effort xhigh (fix agent-effort-reduce AC-3),
// which never read the gate (the main agent did, and would fix for the gate
// instead of the spec); nobody at the cap. Computed on every reply, never
// stored. PL-25: at most two judged rounds; the third is the mechanic alone.
function roundRoles(round, cap) {
  return {
    fixerIfFail: round >= cap ? "none" : "implementer-deep",
    judges: round >= 3 ? "none" : "panel",
  };
}

function out(obj) {
  process.stdout.write(JSON.stringify({ ...obj, root }, null, 2) + "\n");
}
// The subcommands of pipeline-examples-autonomy print ONE JSON line, exactly
// the object: the hook compares the question text byte for byte.
function line(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}
// feature token-diet AC-21: the reply of start/stage/model/mode/await. One
// JSON line whose test lock carries the size of its file list
// (`testLock.fileCount`) instead of the list — every test of the repo, ~240
// thousand characters once implementation began — so the fields after it
// reach the reader. `--full` prints the whole state, indented, as before;
// `get` always does.
function leanLock(obj) {
  if (!obj?.testLock || typeof obj.testLock !== "object") return obj;
  const { files, ...lock } = obj.testLock;
  return { ...obj, testLock: { ...lock, fileCount: Array.isArray(files) ? files.length : 0 } };
}
function reply(obj) {
  if (FULL) out(obj);
  else line({ ...leanLock(obj), root });
}
// feature token-diet AC-4 / AC-5: the `protocol` key of a start/stage reply
// — `{ slices, more, markdown }` for item type `type` entering `stage` —,
// read BEFORE anything is written: a slice that does not read refuses the
// command with the state as it was. A repository without the protocol
// directory (the hook fixtures) replies without the key.
// token-cut AC-14: with `--recipient`, the slices that recipient already holds
// with the same text are skipped (protocol-sent.mjs); the registry write waits
// in `sentNext` until the reply is certain (`commitSent`). `mode`: "dedupe",
// "fresh" (start: the registry is zeroed) or "whole" (resume --slices).
let sentNext = null;
async function protocolFor(type, stage, mode = "dedupe") {
  const p = await slicesFor(type, stage, mode);
  if (!p || type === "retire" || stage === "docs") return p;
  // The project's design system, after the slices: never deduped, its text follows the item.
  const ds = (await projectConfig()).designSystem;
  if (!ds) return p;
  const { designNote } = await import("./design-system.mjs");
  const note = designNote(root, stage === "start" ? null : readState(root), ds);
  return { ...p, markdown: [p.markdown, note].filter(Boolean).join("\n\n") };
}
async function slicesFor(type, stage, mode) {
  const { protocolPresent, stageProtocol, sliceText } = await import("./protocol-slices.mjs");
  if (!protocolPresent(root)) return null;
  let p;
  try {
    p = stageProtocol(root, type, stage);
  } catch (e) {
    return fail(`${e.message} — every protocol slice of '${stage}' must read; nothing was changed`);
  }
  if (!p || !RECIPIENT) return p;
  const { key, next } = dedupe(p, mode === "dedupe" ? readSent(root, RECIPIENT) : {}, (id) => sliceText(root, id));
  sentNext = next;
  return mode === "whole" ? p : key;
}
function commitSent(reset = false) {
  if (reset) clearAllSent(root);
  if (RECIPIENT) writeSent(root, RECIPIENT, sentNext ?? {});
}
// Persist with a fresh `touched` stamp so the Stop gate can tell a live item
// from an abandoned one.
function save(state) {
  return writeState(root, stamp(state));
}
// token-ledger AC-4: the accepted command's stage event; a log failure only warns.
async function logStageEvent(state, event, stage = state.stage) {
  const { appendStageEvent } = await import("./stage-events.mjs");
  const round = state.gate?.round;
  appendStageEvent(root, {
    slug: state.slug ?? state.item,
    startToken: state.startToken ?? "none",
    event,
    stage,
    round: Number.isInteger(round) && round > 0 ? round : null,
    at: process.env.TOKEN_LEDGER_NOW || new Date().toISOString(),
  });
}
// The session id of THIS conversation. CLAUDE_CODE_SESSION_ID is the variable
// the harness sets (the shorter name does not exist — reading it stamped null
// forever and made the whole check dead code).
//
// Deliberately NOT gated on CLAUDE_CODE_CHILD_SESSION: that flag is set in the
// main agent's own Bash too, so using it as a "am I a subagent" test made
// currentSession() return null everywhere and re-killed the check. The id is
// inherited by subagents rather than replaced, so stamping it is safe either
// way — a subagent's `wf` call records the same conversation the Stop payload
// will carry.
function currentSession() {
  return process.env.CLAUDE_CODE_SESSION_ID || process.env.CLAUDE_SESSION_ID || null;
}
// `start` is not the only moment an item gains an owner: `pipeline.md` documents
// resuming an item in a NEW conversation, and `start` refuses while one is
// active. Without re-stamping, every later Stop payload mismatches the original
// session and the gate exits open for the rest of the item. `stage`, `round`,
// `await` and `bail` are deliberate acts of ownership, so they adopt it.
function adopt(state) {
  const s = currentSession();
  if (s) state.session = s;
  return state;
}
// A refusal ends wf with exit 1 and nothing else runs: while the message is
// still on its way, exitAfterFlush waits and this throws, so no state is
// written past the refusal; the throw is swallowed while the process ends.
function fail(msg) {
  process.stderr.write(`wf: ${msg}\n`);
  exitAfterFlush(1);
  throw new Error(`wf: refused: ${msg}`);
}

function failBare(msg) {
  process.stderr.write(`${msg}\n`);
  exitAfterFlush(1);
  throw new Error(`wf: refused: ${msg}`);
}

// fix gateway-go-worktree-precondition AC-5: a step that spends a round (or
// enters validation) refuses an incomplete environment, before any effect.
function refuseIncompleteEnv(step) {
  const { ok, missing } = checkEnv(root);
  if (ok) return;
  const isMain = resolve(root) === resolve(mainRoot(root));
  const how = isMain
    ? "run `git submodule update --init --recursive`"
    : missing.some((m) => m.endsWith(STALE))
      ? `run \`${gcli("worktree-env")} --prepare --replace-stale\``
      : `run \`${gcli("worktree-env")} --prepare\``;
  fail(`${step} needs a complete environment — missing: ${missing.join(", ")}. ${how}, then run it again`);
}

// --- published pages -------------------------------------------------------
// Two moments of the pipeline end in something the USER reads, not the agent:
// the spec (before any test is written) and the closing summary. Both are
// published as Artifacts and recorded in the item state (`wf page`; state.mjs › pageUrl), not
// linked from the doc: they are deleted once the item merges. The record is checked
// rather than trusted in prose because "presented
// at the end" is precisely the step an agent drops when a turn runs long — and
// a dropped one is invisible: the doc still looks complete.
function readDoc(state) {
  const rel = state?.artifacts?.doc;
  if (!rel) return null;
  const abs = join(root, rel);
  return existsSync(abs) ? readFileSync(abs, "utf8") : null;
}

// --- spec approval and freeze (pipeline-examples-autonomy) -----------------
// The approval answer-gate.mjs recorded from the user's answer; null when
// absent or unreadable.
function readSpecApproval() {
  try {
    return JSON.parse(readFileSync(specApprovalPath(root), "utf8"));
  } catch {
    return null;
  }
}
// Whether the approval recorded for the item matches the doc now (rows and
// interface): the check `resume` and `defer` share. Only meaningful in specs.
function specApprovalHolds(state) {
  const ap = readSpecApproval();
  const text = readDoc(state) ?? "";
  return (
    !!ap &&
    ap.slug === (state.slug ?? state.item) &&
    (ap.fingerprint ?? ap.rowsFingerprint) === rowsFingerprint(text) &&
    (ap.interface ?? ap.interfaceFingerprint) === interfaceFingerprint(text) &&
    screensHold(root, text, ap)
  );
}
// night-run: the queue entry of this worktree (by real path), or undefined.
const sameRoot = (e) => {
  try {
    return realpathSync(e.root) === realpathSync(root);
  } catch {
    return e.root === root;
  }
};
// night-run AC-4: an item deferred to the night is not moved on by the day session
// while its queue entry is `queued`; an unreadable queue closes the door.
async function refuseIfQueued(state) {
  if (!state.deferred) return;
  const N = await import("./night-run.mjs");
  let entries;
  try {
    ({ entries } = N.readNightQueue({ cwd: root }));
  } catch (e) {
    return fail(e.message);
  }
  const mine = entries.find((x) => sameRoot(x) && x.status === "queued");
  if (mine) {
    const d = new Date(mine.at);
    const p = (n) => String(n).padStart(2, "0");
    const when = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
    fail(`item deferred to ${when} — wf.mjs defer --cancel to run now`);
  }
}
// AC-11: the rows the user approved stay as approved. The approval is read
// from the state (only wf writes it), never from the file an agent could
// remove. A run ended by `bail` is past the check: its page says why.
const FROZEN = "the spec changed after approval";
async function refuseIfFrozen(state) {
  if (isLegacy(state) || state.bail) return;
  if (state.specApproved && rowsFingerprint(readDoc(state) ?? "") !== state.specApproved.fingerprint)
    fail(
      `${FROZEN}: '## ${L("heading.specs")}' / '## ${L("heading.rules")}' of ${state.artifacts?.doc ?? "the item doc"} are not the ones the user approved. ` +
        `Put them back, or end the run: ${gcli("wf")} bail "<reason>"`
    );
  if (state.specApproved && !screensHold(root, readDoc(state) ?? "", state.specApproved))
    fail(
      `${FROZEN}: '## ${L("heading.screens")}' or its drawings (${SCREENS_FILE}) are not the ones the user approved. ` +
        `Put them back, or end the run: ${gcli("wf")} bail "<reason>"`
    );
}

// retire-lane-llm-speedup AC-12: the one approval of a retire in `specs`, the plan's
// (spec-approval.json, written by the plan question): null = it holds; "missing" or "changed".
function retirePlanApprovalProblem(state) {
  const ap = readSpecApproval();
  if (!ap || ap.slug !== state.slug) return "missing";
  if ((ap.fingerprint ?? ap.rowsFingerprint) !== rowsFingerprint(readDoc(state) ?? "")) return "changed";
  return null;
}

// retire-lane-llm-speedup AC-13: a retire in `specs` whose plan is empty (no `P-n`, no problem) and
// whose subjects were all read. `{ empty: true }`, or `{ empty: false, unread }` when the plan is
// empty but a subject is not read (`unread` is the first one in byte order).
async function emptyRetirePlan(state) {
  const R = await import("./retire.mjs");
  const doc = readDoc(state) ?? "";
  if (!R.planOf(doc).empty) return { empty: false, unread: null };
  const unread = R.unreadSubjects(root, state);
  return unread.length ? { empty: false, unread: unread[0] } : { empty: true, unread: null };
}

// retire-lane AC-12: the `src` files of this tree that differ from HEAD (modified, new or deleted,
// in the index or not) or from the base of the item. A retire never changes code.
async function dirtySrcFiles(rootDir = root) {
  const out = new Set();
  const status = spawnSync("git", ["status", "--porcelain=v1", "-z", "--untracked-files=all"], { cwd: rootDir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (status.status === 0) {
    const parts = status.stdout.split("\0");
    for (let i = 0; i < parts.length; i++) {
      const e = parts[i];
      if (!e) continue;
      out.add(e.slice(3));
      if (e[0] === "R" || e[0] === "C") out.add(parts[++i]);
    }
  }
  let base = null;
  try {
    const { forkBase } = await import("./gate-diff.mjs");
    base = forkBase(rootDir);
  } catch {
    base = null;
  }
  if (base) {
    const d = spawnSync("git", ["diff", "--name-only", "-z", base, "HEAD"], { cwd: rootDir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    if (d.status === 0) for (const f of d.stdout.split("\0")) if (f) out.add(f);
  }
  return [...out].filter((f) => classifyPath(rootDir, f) === "src").sort();
}
async function refuseIfSrcDirty() {
  const dirty = await dirtySrcFiles();
  if (dirty.length) fail(`dirty src: ${dirty[0]}${dirty.length > 1 ? ` (+${dirty.length - 1})` : ""} — a /retire does not change code`);
}
function gitOut(args) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : "";
}
// --- test lock (feature pipeline-pl-1-33, PL-15) ----------------------------
// Every test file of the tree, as guard-stage classifies them. Worktree copies
// and scratch state are not part of the tree.
function allTestFiles(root) {
  const r = spawnSync("git", ["ls-files", "-co", "--exclude-standard"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0) return [];
  return [...r.stdout.split("\n").filter(Boolean), ...submoduleTrackedFiles(root)]
    .filter((f) => !f.startsWith(".claude/state/") && !f.startsWith(".claude/worktrees/"))
    .filter((f) => classifyPath(root, f) === "test")
    .sort();
}
// Fix gate-runs-go-submodule (AC-9, R-4): the files tracked at the HEAD of the
// Go fork submodule (packages.mjs › goFork), as `<fork dir>/<path>`. The fork's own git config
// must not run anything on the host: no fsmonitor, no hooks, no filter
// (risk-paths.mjs › forkGit). A copy without git lists nothing.
function submoduleTrackedFiles(root) {
  const fork = goFork(root);
  if (!fork) return [];
  const sub = join(root, fork.dir);
  if (!existsSync(join(sub, ".git"))) return [];
  const run = forkGit(sub);
  const tracked = run(["ls-tree", "-r", "--name-only", "-z", "HEAD"]);
  if (tracked.status !== 0) return [];
  // Tracked at HEAD, plus what the tests stage wrote and did not commit:
  // untracked outside .gitignore and modified.
  const extra = [run(["ls-files", "-z", "--others", "--exclude-standard"]), run(["ls-files", "-z", "--modified"])]
    .filter((r) => r.status === 0)
    .map((r) => r.stdout);
  return [...new Set([tracked.stdout, ...extra].flatMap((out) => out.split("\0")).filter(Boolean))].map((f) => `${fork.dir}/${f}`);
}
// The tree when implementation began: gate-diff's round-1 `weakened` baseline.
async function photograph(root) {
  try {
    const { snapshotTree } = await import("./gate-diff.mjs");
    return snapshotTree(root);
  } catch {
    return null;
  }
}
// gate-mutate-reuse-speedup AC-18: does a premutate taken on tree `pre` still hold on tree `now`?
// It does when the trees are equal, or differ only in docs that do not count as code (`codeDocs`;
// the item doc is never code). `note` is the failClosed text to append to a refusal, or "".
async function premutateTreeHolds(root, state, pre, now) {
  if (pre === now) return { ok: true, note: "" };
  if (typeof pre !== "string" || typeof now !== "string") return { ok: false, note: "" };
  const d = spawnSync("git", ["-c", "core.quotePath=false", "diff", "--no-renames", "--name-only", "-z", pre, now], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (d.status !== 0) return { ok: false, note: "" };
  const itemDoc = state?.artifacts?.doc;
  const changed = d.stdout.split("\0").filter((p) => p && p !== itemDoc);
  const docs = changed.filter((p) => p.startsWith("docs/"));
  if (docs.length !== changed.length) return { ok: false, note: "" };
  if (!docs.length) return { ok: true, note: "" };
  try {
    const { codeDocs } = await import("./gate-diff.mjs");
    const r = codeDocs({ root, paths: docs, trees: [pre, now] });
    return { ok: !r.failClosed && r.code.length === 0, note: r.failClosed ? ` — docs counted as code: ${r.failClosed}` : "" };
  } catch {
    return { ok: false, note: "" };
  }
}
// Fix gate-followups (AC-9): the fork point every photograph records with it
// (`git merge-base HEAD development`), or null when there is none.
async function forkBaseNow(root) {
  try {
    const { forkBase } = await import("./gate-diff.mjs");
    return forkBase(root);
  } catch {
    return null;
  }
}
// Fix gate-followups (gate round 2): the commit HEAD points at, recorded with
// every photograph next to its fork point (`testLock.head`, `gate.heads`), or
// null. It anchors the branch reflog gate-diff reads the item's commits from.
async function headNowSafe(root) {
  try {
    const { headNow } = await import("./gate-diff.mjs");
    return headNow(root);
  } catch {
    return null;
  }
}
// `gate.bases` (or `gate.heads`) with position `i` set to `base`: positions
// before it that are missing (an older state) are null, and nothing after it
// is kept.
function basesWith(bases, i, base) {
  const old = Array.isArray(bases) ? bases : [];
  return Array.from({ length: i + 1 }, (_, k) => (k === i ? base : typeof old[k] === "string" ? old[k] : null));
}
// A path as the lock records it: repo-relative with `/`, from an absolute
// path or one relative to the cwd.
function repoPath(p) {
  return relative(root, resolve(process.cwd(), p)).split(sep).join("/");
}
// The active unlocks and the pending unlock requests. Both end with the lock.
function clearUnlocks() {
  writeStateList(root, "unlocks.json", []);
  writeStateList(root, "unlock-requests.json", []);
}
// What the lock saw during ONE item: the blocked attempts and every unlock the
// test-owner used (append-only history — `test-lock` and `stage docs` clear
// only the ACTIVE set, so the page still shows the unlock). A new item starts
// clean, and never inherits the spec approval of the one before it, nor the
// protected versions of its tests.
function resetLockHistory() {
  for (const f of ["unlocks.json", "unlock-requests.json", "unlock-history.jsonl", "lock-appends.jsonl", "test-lock.log", "spec-approval.json", "screens.html", "scope-approval.json", "questions.json", "interview.json", PROTECTED_TESTS])
    rmSync(join(root, ".claude", "state", f), { force: true });
}

// PL-15: the stage order. Forward one step at a time — a skip bypasses the
// entry checks of the stage it jumps over (red check, test lock, the /hotfix
// lane check). Going back is allowed only on the record.
const ORDER = {
  feature: ["specs", "tests", "implementation", "validation", "docs"],
  fix: ["specs", "tests", "implementation", "validation", "docs"],
  hotfix: ["tests", "implementation", "validation", "docs"],
  // retire-lane AC-2: the lane that only removes tests has no implementation stage.
  retire: ["specs", "tests", "validation", "docs"],
};

// Every block is escapable, on the record: the flag needs a reason, and the
// reason is echoed into the JSON reply so it lands in the turn's transcript.
function escapeReason(flagName, given, reason) {
  if (given !== flagName) return null;
  if (!reason) fail(`${flagName} needs a reason: ${flagName} "<reason>"`);
  return reason;
}

// --- run-split plan (feature agent-split-token-cut AC-6 / AC-7) --------------
// Entering implementation needs the test-writer's plan, entering validation
// the implementer's — each revalidated against the spec as it is now. /hotfix
// and an item of the old flow are exempt.
function refuseWithoutLots(state, doc, role) {
  if (isLegacy(state) || state.type === "hotfix") return;
  const plan = state.lots?.[role];
  if (plan === undefined || plan === null) fail(`no run plan of the ${role} (wf.mjs lots ${role})`);
  const v = validateLots(plan, { ...specIdsOf(doc ?? ""), role, stage: LOT_STAGE[role], root });
  if (!v.ok) fail(`the run plan of the ${role} does not hold for the current spec: ${v.error} — record another: wf.mjs lots ${role} <plan.json>`);
}

// --- OKF (feature pipeline-writes-okf) -------------------------------------
// A repository has an OKF bundle when docs/index.md is a file; without one
// nothing below runs (the hook fixtures have none). Checked here, before the
// lazy imports, so a copy of wf.mjs + state.mjs alone keeps working.
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const STAMP_CMD = `${okfMigrateCli()} --stamp`;
function hasOkfBundle() {
  if (!okfEnabled(root)) return false;
  try {
    return statSync(join(root, "docs", "index.md")).isFile();
  } catch {
    return false;
  }
}

// AC-11: the item doc, from docs/templates/<type>.md, written exclusively —
// an existing doc (a resumed item, a draft) is never touched. created ·
// exists · no-template · template-invalid; only an unexpected write error
// throws.
// RETIRE_SKELETON lives in interview.mjs (specWritten compares against it).
async function seedItemDocFile(state) {
  const abs = join(root, state.artifacts.doc);
  if (existsSync(abs)) return "exists";
  let templateText;
  try {
    templateText = readFileSync(templatePath(root, `${state.type}.md`, locale()), "utf8");
  } catch {
    // A retire always has its doc (the scope and the plan are written into it): a tree without
    // docs/templates/retire.md gets the bare skeleton of the headings the lane reads.
    if (state.type !== "retire") return "no-template";
    templateText = RETIRE_SKELETON;
  }
  const { seedItemDoc } = await import("./okf-seed.mjs");
  const seeded = seedItemDoc({ templateText, type: state.type, slug: state.slug, date: state.created, now: new Date(), hotfixKind: state.hotfixKind });
  if (seeded.error) return "template-invalid";
  mkdirSync(dirname(abs), { recursive: true });
  try {
    writeFileSync(abs, seeded.text, { flag: "wx" });
  } catch (e) {
    if (e?.code === "EEXIST") return "exists";
    throw e;
  }
  return "created";
}

// AC-16: entering docs regenerates the indexes and stamps what the item
// changed — reported, never a refusal: { exit, changed, files, invalid, next },
// a fixed shape when the script exits 2, dies or prints no readable JSON, and
// null without a bundle.
function okfStampRun() {
  if (!hasOkfBundle()) return null;
  const r = spawnSync(process.execPath, [VENDORED ? join("scripts", "okf-migrate.mjs") : okfMigrateScript(root), "--root", "docs", "--stamp"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  const exit = r.status === null ? "signal" : r.status;
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    json = null;
  }
  const readable =
    (exit === 0 || exit === 1) && json && Number.isInteger(json.changed) && Array.isArray(json.files) && Array.isArray(json.invalid);
  if (!readable) {
    const why = (r.stderr ?? "").trim().split("\n")[0];
    process.stderr.write(`wf: ${STAMP_CMD} did not run to the end (exit ${exit})${why ? `: ${why}` : ""}\n`);
    return { exit, changed: 0, files: [], invalid: [], next: null };
  }
  const next =
    json.changed > 0
      ? `commit the ${json.changed} file(s) okf-migrate wrote under docs/ (git add docs && git commit); after the last edit in docs/, run ${STAMP_CMD} again and commit before finish`
      : null;
  return { exit, changed: json.changed, files: json.files, invalid: json.invalid, next };
}

// A validator error as the refusals print it: `<file> <rule>[ <detail>]`.
const okfLine = (e) => `${e.file} ${e.rule}${e.detail ? ` ${e.detail}` : ""}`;

// AC-14: the errors of SPEC_BLOCKING_RULES the validator's structure mode
// finds in the item doc itself — what leaves it outside OKF or would force an
// edit of '## Specifications' / '## Rules' after the approval. A validator
// that cannot run is one blocker (fail closed: nothing was checked).
async function okfSpecBlockers(state) {
  const rel = String(state?.artifacts?.doc ?? "");
  // A retire doc lives in docs/ whatever the rest of the tree holds: its two questions check it.
  if (!(hasOkfBundle() || state?.type === "retire") || !rel.startsWith("docs/")) return [];
  const { checkBundle, errorLine, SPEC_BLOCKING_RULES } = await import("./okf-check.mjs");
  let res;
  try {
    res = checkBundle(join(root, "docs"), { mode: "structure" });
  } catch (e) {
    return [errorLine(e, "okf-check")];
  }
  const docRel = rel.slice("docs/".length);
  return res.errors.filter((e) => e.file === docRel && SPEC_BLOCKING_RULES.includes(e.rule)).map(okfLine);
}

// The validator could not run (`okf-check exit <n>`, okfStatus): no rule was
// checked, pii-suspect included.
const okfValidatorDead = (p) => p.startsWith("okf-check exit ");

// AC-17 / AC-18: the problems of the full OKF state that refuse `finish` —
// all of them, or under `--no-okf` the pii-suspect ones plus a validator that
// did not run: the escape never covers personal data, so it cannot conclude
// on a bundle nobody checked for it (fail closed, as okfSpecBlockers).
async function okfFinishProblems(okfWaived) {
  if (!hasOkfBundle()) return [];
  const { okfStatus } = await import("./okf-check.mjs");
  const { problems } = okfStatus(root);
  return okfWaived ? problems.filter((p) => /(^|\s)pii-suspect(\s|$)/.test(p) || okfValidatorDead(p)) : problems;
}

// Fix agent-effort-reduce AC-4: the effort `role` runs at, from its agent
// file (agent-effort.mjs). Imported lazily, like the ledger: a copy of wf.mjs
// without the module still records the model, with the effort `unknown`.
async function effortModule() {
  try {
    return await import("./agent-effort.mjs");
  } catch (e) {
    process.stderr.write(`wf: effort not read: ${e?.message ?? e}\n`);
    return null;
  }
}
// A JSON object (not null, not a list): what `efforts` must be to be kept.
function isRecord(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

// --- token diet (feature token-diet) ------------------------------------------
// AC-13: a lens role recorded by `model` is also a run of that lens in the
// local ledger `gate-stats.mjs --lens` measures. The ledger is a by-product:
// a write that fails only warns, the command goes on.
async function recordLensRun(state, role) {
  try {
    const { appendLensRun } = await import("./gate-stats.mjs");
    const r = appendLensRun(root, { slug: state.slug ?? state.item, round: state.gate?.round, lens: role, tier: state.gate?.tier });
    if (r.error) process.stderr.write(`wf: ledger not written: ${r.error}\n`);
  } catch (e) {
    process.stderr.write(`wf: ledger not written: ${e?.message ?? e}\n`);
  }
}

// AC-18: the fold, decided once at round 1 — tier and axes of the diff now,
// the reduced-tier window of the ledger, the preflight of this item — and
// frozen in `gate.fold`. Anything that cannot be computed folds nothing:
// every lens runs.
async function decideFold(state) {
  try {
    const { tierOf } = await import("./risk-paths.mjs");
    const { lensWindowStats, foldLenses, FOLDABLE_LENSES } = await import("./gate-stats.mjs");
    const t = tierOf(root);
    const stats = lensWindowStats(root, { tier: "reduced", activeSlug: state.slug ?? state.item });
    const preflight = state.gate?.preflightWaived ? "waived" : state.models?.preflight ? "ran" : "missing";
    const { folded } = foldLenses({ type: state.type, tier: t.tier, axes: t.axes, lenses: [...FOLDABLE_LENSES], stats, preflight });
    return { round: 1, folded };
  } catch (e) {
    process.stderr.write(`wf: the lens fold could not be decided (${e?.message ?? e}) — every lens runs\n`);
    return { round: 1, folded: [] };
  }
}

// --- branch first (fix branch-first-mainline) --------------------------------
// The mainline waiver at `file` (this tree's by default), or null when absent
// or unreadable.
function readMainlineWaiver(file = mainlineWaiverPath(root)) {
  try {
    const w = JSON.parse(readFileSync(file, "utf8"));
    return w && typeof w === "object" && !Array.isArray(w) ? w : null;
  } catch {
    return null;
  }
}
// Why waiver `w` does not let item `slug` start on `branch` in this session;
// null = it does. R-3: no expiry, but bound to the session that recorded it —
// a non-empty id equal to this one. The id itself is never printed.
function waiverMismatch(w, slug, branch) {
  if (!w) return "no mainline waiver is recorded in this tree";
  if (w.slug !== slug) return `the mainline waiver of this tree is for another item ('${String(w.slug)}')`;
  if (w.branch !== branch) return `the mainline waiver of this tree is for ${String(w.branch)}, not ${branch}`;
  if (typeof w.session !== "string" || !w.session) return "the mainline waiver of this tree carries no session";
  const session = currentSession();
  if (!session || w.session !== session) return "the mainline waiver of this tree was given in another session";
  return null;
}
// AC-1: off the mainline, null (any waiver stays where it is); on it, the
// waiver that lets `slug` start there — or a refusal that names both ways
// out. A detached HEAD has no branch to start on.
function mainlineStartWaiver(slug, branch) {
  if (!branch)
    fail(
      "start: no branch is checked out here (detached HEAD) — check out a branch first (the item's own worktree, " +
        "or its own branch) and start there. Nothing was started."
    );
  if (!isMainline(branch)) return null;
  const w = readMainlineWaiver();
  const why = waiverMismatch(w, slug, branch);
  if (why)
    fail(
      `start: ${branch} is the mainline — an item runs on its own branch. Create the item's worktree (EnterWorktree, ` +
        "then `git merge --ff-only development` in it — a /hotfix based on another branch: `git reset --keep <base>`) and start there. Only when the user asked to work on " +
        `${branch} directly: ask the question \`${gcli("wf")} mainline-question ${slug}\` prints ` +
        `(AskUserQuestion, exact text and labels), then start again. (${why}; nothing was started)`
    );
  return w;
}
// R-1: take the waiver out of its place with one atomic rename, so of several
// concurrent starts exactly one gets it; what was taken is checked again (a
// new approval may have replaced the file in between).
function claimMainlineWaiver(slug, branch) {
  const file = mainlineWaiverPath(root);
  const claimed = `${file}.${process.pid}.claimed`;
  try {
    renameSync(file, claimed);
  } catch (e) {
    fail(`start: the mainline waiver of ${slug} was used by another start meanwhile (${e?.code ?? e}) — nothing was started`);
  }
  const why = waiverMismatch(readMainlineWaiver(claimed), slug, branch);
  if (why) {
    releaseMainlineWaiver(claimed);
    fail(`start: the mainline waiver changed while this start ran (${why}) — nothing was started; start again`);
  }
  return claimed;
}
// The state `finish` / `abandon` archived last in this tree (state.mjs ›
// archiveState), or null.
function readLastArchived() {
  try {
    const s = JSON.parse(readFileSync(join(root, ".claude", "state", "archive", ".last-current.json"), "utf8"));
    return s && typeof s === "object" && !Array.isArray(s) ? s : null;
  } catch {
    return null;
  }
}
// AC-5: the item of this tree an argument-less `merge-question` on `branch`
// (a mainline) speaks of, or null. The active item is the tree's. An archived
// one outlives the conversation that closed it (`finish`/`abandon` stamp it):
// it counts only for that conversation (its session not empty and equal to
// this one, as R-3 binds the waiver) and on the branch it was waived on — any
// other merge question here is about another item.
function treeItemOn(branch) {
  const active = readState(root);
  if (active) return active;
  const last = readLastArchived();
  const session = currentSession();
  return session && last?.session === session && last.mainlineWaived?.branch === branch ? last : null;
}
// A start that took the waiver and then failed puts it back — unless a newer
// approval already took its place.
function releaseMainlineWaiver(claimed) {
  const file = mainlineWaiverPath(root);
  try {
    if (existsSync(file)) rmSync(claimed, { force: true });
    else renameSync(claimed, file);
  } catch {
    /* best effort: the start is refused either way */
  }
}

// AC-26: the round FACTS files hold the item's diffs; they end with the item.
function removeFactsFiles() {
  clearAllSent(root); // the protocol-sent registry ends with the item
  rmSync(join(root, ".claude", "state", "out", "bash-cap"), { recursive: true, force: true }); // the Bash output cap logs (test-output.mjs cap)
  const dir = join(root, ".claude", "state", "out");
  let names = [];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const n of names.filter((x) => /^\.?facts-round-/.test(x))) {
    try {
      rmSync(join(dir, n), { force: true });
    } catch (e) {
      process.stderr.write(`wf: could not delete ${join(".claude", "state", "out", n)}: ${e?.code ?? e?.message ?? e}\n`);
    }
  }
}

// specs-ask-many-questions AC-15: `--no-interview "<reason>"` of spec-question / plan-question (the
// one question of a /retire). Returns the trimmed reason, or null when the option is absent. Checked
// before every other refusal.
async function noInterviewReason() {
  if (!argvRest.includes("--no-interview")) return null;
  const raw = flagValue("--no-interview");
  const reason = raw.trim();
  if (reason.length < 1 || reason.length > 200 || /[\r\n()]/.test(reason)) fail(`${cmd}: --no-interview: invalid reason (1 to 200 characters, no line break and no parentheses)`);
  const { findPii } = await import("./okf-check.mjs");
  if (findPii(reason).length) fail(`${cmd}: --no-interview: reason holds personal data`);
  const state = readState(root);
  if (state && state.interview !== 1) fail(`${cmd}: --no-interview does not apply to this item`);
  return reason;
}

// The interview state files must be readable (AC-13) and the escape reason is recorded once the question prints.
function recordWaiver(state, reason) {
  if (reason === null || state.interviewWaived === reason) return;
  state.interviewWaived = reason;
  save(adopt(state));
}

// The project's config (gated.config.json), or the defaults when it cannot be read.
async function projectConfig() {
  const { loadConfig } = await import("./config.mjs");
  try {
    return loadConfig(root);
  } catch (e) {
    fail(`${cmd}: ${e.message}`);
  }
}
// `--base <branch>` of `start`: null when absent.
function baseFlag() {
  const i = argvRest.indexOf("--base");
  if (i === -1) return null;
  const v = argvRest[i + 1];
  if (!v || v.startsWith("--")) fail("--base needs a branch: start <slug> hotfix <incident|small> --base <branch>");
  return v;
}
// The base a starting item records, or null (the item uses branches.base). Refuses a --base off the
// hotfix lane, outside branches.hotfixBases, or without the user's recorded answer for this slug
// in this session; and a hotfix with a choice to make that names no --base.
async function chooseStartBase(slug, type) {
  const flag = baseFlag();
  if (type !== "hotfix") {
    if (flag !== null) fail(`start: --base is only for a /hotfix — a ${type} forks from and merges into branches.base. Nothing was started.`);
    return null;
  }
  const cfg = await projectConfig();
  const bases = hotfixBasesOf(cfg);
  const ask = `ask the question \`${gcli("wf")} base-question ${slug}\` prints (AskUserQuestion, exact text and labels), then start again with --base <the chosen branch>`;
  if (flag === null) {
    if (bases.length > 1) fail(`start: this project offers a hotfix more than one base (${bases.join(", ")}) — ${ask}. Nothing was started.`);
    return null;
  }
  if (!bases.includes(flag)) fail(`start: --base ${flag} is not in branches.hotfixBases (${bases.join(", ")}). Nothing was started.`);
  let choice = null;
  try {
    choice = JSON.parse(readFileSync(baseChoicePath(root), "utf8"));
  } catch {
    choice = null;
  }
  const session = currentSession();
  const why = !choice
    ? "no answer to the base question is recorded"
    : choice.slug !== slug
      ? `the recorded answer is for another item ('${String(choice.slug)}')`
      : !session || choice.session !== session
        ? "the recorded answer was given in another session"
        : choice.base !== flag
          ? `the user chose ${String(choice.base)}, not ${flag}`
          : null;
  if (why) fail(`start: --base ${flag} needs the user's answer — ${why}; ${ask}. Nothing was started.`);
  // A base other than the configured one: the item must sit exactly on it, or its diff would carry
  // what only the other branch holds.
  if (flag !== configBase(cfg)) {
    const head = gitOut(["rev-parse", "--verify", "-q", "HEAD^{commit}"]);
    const tip = gitOut(["rev-parse", "--verify", "-q", `refs/heads/${flag}^{commit}`]);
    if (!tip) fail(`start: there is no local branch ${flag} here. Nothing was started.`);
    if (head !== tip)
      fail(
        `start: this tree is not on ${flag} (HEAD ${String(head).slice(0, 8) || "?"}, ${flag} ${tip.slice(0, 8)}) — a hotfix based on ${flag} forks from it: ` +
          `in the item's worktree run \`git reset --keep ${flag}\`, then start again. Nothing was started.`
      );
  }
  return { base: flag };
}

switch (cmd) {
  case "start": {
    const slug = a;
    const type = b;
    if (!slug || !DOC_DIR[type])
      fail("usage: start <slug> <feature|fix> | start <slug> hotfix <incident|small> | start <slug> retire <path|glob>");
    // pipeline-writes-okf AC-26: the slug names the doc's path and seeds its
    // title — `../x` would write outside docs/, a quote or a capital would
    // break the frontmatter.
    if (!SLUG.test(slug))
      fail(`the slug '${slug}' is not kebab-case (^[a-z0-9]+(-[a-z0-9]+)*$): lowercase letters and digits, single hyphens`);
    // The modes are gone: every item runs by itself after specs. A `pause` or
    // `auto` left over from the old command line is accepted and ignored.
    if (type === "retire" && !c) fail("usage: start <slug> retire <path|glob>");
    // The plugin's hooks must be running in this session: without them the
    // pipeline would run with no guard at all (plugin-root › sessionMarkerPath).
    if (!VENDORED) {
      const sid = currentSession();
      if (!sid) fail("start: no session id (CLAUDE_CODE_SESSION_ID) — run the pipeline from a Claude Code session with the gated-pipeline plugin enabled");
      if (!existsSync(sessionMarkerPath(mainRoot(root), sid)))
        fail(
          "start: the gated-pipeline hooks have not run in this session (no SessionStart marker). " +
            "The guards would not run either. Check that the plugin is enabled and installed for this project (`claude plugin list`; " +
            "enabled in .claude/settings.json alone, it loads after the session starts — run `claude plugin install <plugin> --scope project`), " +
            "that managed settings do not set allowManagedHooksOnly, then start a new session and try again."
        );
    }
    if (type !== "hotfix" && argvRest.includes("--base"))
      fail(`start: --base is only for a /hotfix — a ${type} forks from and merges into branches.base. Nothing was started.`);
    if (type !== "hotfix" && type !== "retire" && c !== undefined && !["pause", "auto"].includes(c))
      fail(`start takes no '${c}': start <slug> <feature|fix> (the pause/auto modes were removed)`);
    // PL-1: /hotfix is also the small lane. An incident defers majors to a
    // follow-up /fix; a small non-urgent change fixes them in the same round.
    if (type === "hotfix" && !["incident", "small"].includes(c))
      fail("hotfix needs its kind: start <slug> hotfix <incident|small> — ask the user which");
    const existing = readState(root);
    if (existing && existing.stage !== "done")
      fail(
        `an item is already active: "${existing.item}" at stage '${existing.stage}'. ` +
          "Finish or archive it before starting another (one active item per worktree)."
      );
    // The branch a /hotfix forks from and merges back into: the user's answer to the base question
    // (`base-question`), recorded by the answer hook. Every other lane keeps branches.base.
    const startBase = await chooseStartBase(slug, type);
    // retire-lane AC-1: every check of a retire runs here, before anything is written — the target,
    // the test files it holds, the doc that must not exist yet.
    let retireScope = null;
    if (type === "retire") {
      const { canonicalTarget, targetTestFiles } = await import("./retire.mjs");
      const canon = canonicalTarget(c, root);
      if (canon.error) fail(`${canon.error} — nothing was started`);
      if (!targetTestFiles(root, canon.target).length) fail(`no test file in the target: ${canon.target} — nothing was started`);
      const docRel = `docs/${DOC_DIR.retire}/${todayISO()}-${slug}.md`;
      if (existsSync(join(root, docRel))) fail(`the doc ${docRel} already exists — nothing was started`);
      retireScope = canon.target;
    }
    // fix branch-first-mainline AC-1: the branch the item starts on, and the
    // waiver that lets it start on the mainline (null off the mainline). A
    // tree outside any git repository has no branch, no mainline and nothing
    // to commit on: the rule does not apply there (and no `startBranch`).
    const inRepo = spawnSync("git", ["rev-parse", "--git-dir"], { cwd: root, encoding: "utf8" }).status === 0;
    const startBranch = inRepo ? gitOut(["branch", "--show-current"]) : null;
    const waiver = inRepo ? mainlineStartWaiver(slug, startBranch) : null;
    // token-diet AC-5: the first slices, read before anything is written.
    const protocol = await protocolFor(type, "start", "fresh");
    // R-1: every other check passed — the waiver is consumed now, by an atomic
    // rename, before the item exists; of concurrent starts only one wins it.
    const claimed = waiver ? claimMainlineWaiver(slug, startBranch) : null;
    const created = todayISO();
    resetLockHistory();
    const state = {
      item: slug,
      slug,
      type,
      // Hotfix is the incident lane: its one-line problem note lives in
      // docs/** (writable at every stage), so it skips the specs hop and starts
      // where the regression test gets written.
      stage: type === "hotfix" ? "tests" : "specs",
      // The new flow (state.mjs › isLegacy): spec approved by a question,
      // frozen afterwards, no modes.
      flow: 2,
      // specs-ask-many-questions AC-1: the interview lock applies to a new item (not /hotfix).
      ...(type === "hotfix" ? {} : { interview: 1 }),
      // Told apart from an item of the same slug and day started later (cascade stillActive).
      startToken: randomBytes(16).toString("hex"),
      // Binds the item to this conversation: a crashed session's leftovers
      // must not gate a later, unrelated one in the same tree. The harness
      // sets CLAUDE_CODE_SESSION_ID (the shorter name does not exist — reading
      // it stamped null forever and made this check dead code).
      // Subagents carry their OWN session id (CLAUDE_CODE_CHILD_SESSION=1), so
      // a `wf start` from a subagent must not stamp it: the parent's Stop
      // payload would never match and the gate would be off for the whole item.
      session: currentSession(),
      // The engine version the item started with: `stage` refuses another one,
      // so the rules cannot change between two rounds of the same item.
      ...(VENDORED ? {} : { pluginVersion: pluginVersion() }),
      testScope: readPrefs(root).testScope || null,
      ...(type === "hotfix" ? { hotfixKind: c } : {}),
      ...(startBase ? { base: startBase.base } : {}),
      // defect-origin-trace AC-6: only a fix or hotfix started now owes a `## Origin` at finish.
      ...(type === "fix" || type === "hotfix" ? { origin: 1 } : {}),
      ...(retireScope ? { retireScope } : {}),
      created,
      artifacts: { doc: `docs/${DOC_DIR[type]}/${created}-${slug}.md`, tests: [] },
      // fix branch-first-mainline: guard-stage gates commits on the mainline
      // for an item that has it and no waiver; the page shows the waiver.
      ...(startBranch ? { startBranch } : {}),
      ...(claimed ? { mainlineWaived: { branch: startBranch, at: new Date().toISOString() } } : {}),
    };
    // pipeline-writes-okf AC-11: the doc is born with its OKF frontmatter.
    let docSeed;
    try {
      docSeed = await seedItemDocFile(state);
    } catch (e) {
      // R-1: nothing was started, so the waiver goes back untouched.
      if (claimed) releaseMainlineWaiver(claimed);
      fail(`could not write the item doc ${state.artifacts.doc}: ${e?.code ?? e?.message ?? e} — nothing was started`);
    }
    // retire-lane AC-21: a feature or fix whose seeded doc carries `## Retirement candidates` must
    // fill it in before `finish`; an item opened without the section (or without a template) is not asked.
    if ((type === "feature" || type === "fix") && docSeed === "created") {
      try {
        if (new RegExp(`^##\\s+${reEsc(L("heading.retireCandidates"))}\\s*$`, "m").test(readFileSync(join(root, state.artifacts.doc), "utf8"))) state.nominations = true;
      } catch {
        // no readable doc: no nominations
      }
    }
    const saved = save(state);
    await logStageEvent(saved, "start");
    rmSync(join(stateDir(root), "mem-resumes.json"), { force: true });
    // fix gateway-go-worktree-precondition AC-4: the item exists; prepare the
    // tree's environment. Never a reason for `start` to fail.
    let env;
    try {
      const r = prepareEnv(root, { replaceStale: true });
      env = { done: r.done ?? [], warnings: r.warnings ?? [], missing: r.missing ?? [] };
    } catch (e) {
      // The prepare broke midway: what is missing is still the tree's to say.
      let missing = [];
      try {
        missing = checkEnv(root).missing ?? [];
      } catch {
        // nothing more to tell
      }
      env = { done: [], warnings: [String(e?.message ?? e)], missing };
    }
    commitSent(true);
    // The choice is used up by the item it chose for.
    if (startBase) rmSync(baseChoicePath(root), { force: true });
    reply({ ...saved, docSeed, env, ...(protocol ? { protocol } : {}) });
    if (claimed) rmSync(claimed, { force: true });
    break;
  }
  case "base-question": {
    // The exact question whose answer the hook records as the base of hotfix <slug>. Asked only where
    // the config offers a choice; the item named here is the one the answer counts for.
    if (!a) fail("usage: base-question <slug>");
    if (!SLUG.test(a)) fail(`the slug '${a}' is not kebab-case (^[a-z0-9]+(-[a-z0-9]+)*$)`);
    const cfg = await projectConfig();
    const bases = hotfixBasesOf(cfg);
    if (bases.length < 2)
      fail(`base-question: branches.hotfixBases offers only ${bases[0]} — there is nothing to ask; start the hotfix without --base (it forks from ${bases[0]})`);
    const session = currentSession();
    if (!session) fail("base-question: no session id (CLAUDE_CODE_SESSION_ID) — ask it from the Claude Code session that starts the item");
    const file = baseAskedPath(root);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ slug: a, session, at: new Date().toISOString() }, null, 2) + "\n");
    // A choice left by an earlier question no longer counts.
    rmSync(baseChoicePath(root), { force: true });
    const q = baseQuestionFor(cfg);
    line({ question: q.question, header: q.header, options: q.options.map(({ label, description }) => ({ label, description })) });
    break;
  }
  case "mainline-question": {
    // fix branch-first-mainline AC-2: the exact question whose approve label
    // records the mainline waiver (answer-gate.mjs rebuilds it at answer
    // time). Only where there is something to waive.
    const branch = gitOut(["branch", "--show-current"]);
    const why = mainlineQuestionRefusal(a, branch, readState(root));
    if (why) fail(`mainline-question: ${why}`);
    line(mainlineQuestionFor(a, branch));
    break;
  }
  case "stage": {
    const state = readState(root);
    if (!state) fail("no active item");
    if (!STAGES.includes(a)) fail(`unknown stage '${a}'`);
    // 'done' belongs to `finish` alone. Setting it here silences the Stop gate
    // without archiving, leaving a second, divergent notion of "done".
    if (a === "done") fail("use `finish` to complete an item, not `stage done`");
    if (!VENDORED && state.pluginVersion && state.pluginVersion !== pluginVersion())
      fail(
        `stage: this item started on gated-pipeline ${state.pluginVersion} and the engine now is ${pluginVersion() || "unknown"} — ` +
          "the gate's rules would change in the middle of the item. Finish it on its version (`claude plugin install gated-pipeline@<marketplace>` pinned to it, then /reload-plugins), or abandon it with the user's approval."
      );
    const order = ORDER[state.type] ?? ORDER.feature;
    const at = order.indexOf(state.stage);
    const to = order.indexOf(a);
    if (to === -1) fail(`a ${state.type} has no '${a}' stage (${order.join(" → ")})`);
    // Before any other refusal: a spec that changed after its approval stops
    // every step forward, whatever else is wrong with the move.
    if (at !== -1 && to > at) await refuseIfFrozen(state);
    // A retire reads the night queue last (AC-10): after its scope and plan checks.
    if (a === "tests" && state.type !== "retire") await refuseIfQueued(state);
    // retire-lane-llm-speedup AC-13: the one exception to one stage at a time — a /retire in `specs`
    // whose plan is empty and whose subjects were all read goes straight to docs (nothing to apply).
    let emptyJump = false;
    if (state.type === "retire" && state.stage === "specs" && a === "docs") {
      const e = await emptyRetirePlan(state);
      if (e.unread) fail(`subject without a choice: ${e.unread}`);
      emptyJump = e.empty;
    }
    let rewind = null;
    if (at !== -1 && to < at) {
      // AC-34: the user approved the spec once; an agent does not reopen it.
      if (a === "specs" && !isLegacy(state) && state.specApproved)
        fail(
          "the spec was approved by the user and is not reopened by the run. If the run cannot go on with it, " +
            `end it: ${gcli("wf")} bail "<reason>"`
        );
      rewind = flagValue("--rewind");
      if (!rewind)
        fail(
          `going back from '${state.stage}' to '${a}' needs a recorded reason: stage ${a} --rewind "<reason>" ` +
            "(it is listed on the summary page)"
        );
    } else if (!emptyJump && at !== -1 && to > at + 1)
      fail(
        `stages move one step at a time: '${state.stage}' → '${order[at + 1]}' comes first ` +
          "(a skip bypasses that stage's entry checks)"
      );
    // token-diet AC-4: the slices of the stage this move enters, read before
    // any check writes anything — a slice that does not read refuses the move.
    const protocol = await protocolFor(state.type, a);
    // An item of the OLD flow leaving specs in pause mode keeps its rule: the
    // spec page, or its recorded waiver. (The new flow's door is further down:
    // page and approval, no waiver.)
    let specPageWaived = null;
    if (isLegacy(state) && state.stage === "specs" && state.mode === "pause" && state.type !== "hotfix") {
      specPageWaived = escapeReason("--no-spec-page", b, c);
      if (!specPageWaived && !pageUrl(state, readDoc(state), "spec")) {
        fail(
          `pause mode leaves 'specs' through a published spec page: ${pageMissing("spec")} ` +
            `(see \`${gcliShort("wf")} protocol pages\`). To skip it on purpose: stage tests --no-spec-page "<reason>"`
        );
      }
    }
    const from = state.stage;
    const doc = readDoc(state);

    // PL-4 / PL-5 / PL-6: leaving specs needs a spec the tests can be written
    // against — an Interface checked against the repo, a failure mode per AC,
    // and the sample questions answered. Both modes.
    let interfaceWaived = null;
    if (from === "specs" && a !== "specs" && state.type !== "hotfix" && state.type !== "retire") {
      if (!doc) fail(`the spec doc ${state.artifacts?.doc ?? ""} does not exist — write it before leaving specs`);
      interfaceWaived = flagValue("--no-interface");
      if (!interfaceWaived) {
        const { parseInterface, checkInterface, repoSearch } = await import("./interface-check.mjs");
        const entries = parseInterface(doc);
        if (entries === null)
          fail(
            `the spec has no "## ${L("heading.interface")}" section (\`- ${L("iface.new")}: \`X\`\` / \`- ${L("iface.existing")}: \`X\`\`; ` +
              `\`- _(${L("placeholder.none")})_\` when nothing). Escape: --no-interface "<reason>"`,
          );
        const res = checkInterface(entries, repoSearch(root));
        if (!res.ok)
          fail(
            `## ${L("heading.interface")} does not match the repo:\n${res.problems.map((p) => `  - ${p.reason}`).join("\n")}\n` +
              'Fix the names, or: --no-interface "<reason>"'
          );
      }
      const spec = docSection(doc, L("heading.specs")) ?? doc;
      const failureLabel = `**${L("label.failure")}:**`;
      const noFailure = spec
        .split("\n")
        .filter((l) => /\*\*AC-\d+\*\*/.test(l) && !l.includes(failureLabel))
        .map((l) => l.match(/\*\*(AC-\d+)\*\*/)[1]);
      if (noFailure.length)
        fail(`every AC names its failure mode: add "· ${failureLabel} <what breaks if it is missing>" to ${noFailure.join(", ")}`);
      const q = docSection(doc, L("heading.sampleQuestions"));
      const answered = (q ?? "")
        .split("\n")
        .map((l) => l.replace(/^\s*[-*]\s+/, "").trim())
        .some((l) => l && !/^<[^]*>$/.test(l));
      if (!answered)
        fail(
          `"## ${L("heading.sampleQuestions")}" is empty: run the spec-questioner samples, answer or ask what they raise, ` +
            `and record it (\`- _(${L("placeholder.noEntries")})_\` when they raised nothing)`
        );
    }

    // pipeline-examples-autonomy AC-3 / AC-10: the tests are written from
    // rows the user saw and approved. In this order, citing only the first
    // that fails: examples → page link → approval → fingerprint. Nothing
    // waives it (`--no-spec-page` is not read here).
    let specApproved = null;
    let specApprovedRemovals = null;
    // retire-lane-llm-speedup AC-12/AC-13: the plan alone, citing only the first problem: a problem
    // of the plan · an empty plan · no link under '## Published plan' · no plan
    // approval · an approval of another version · the item in the night queue.
    if (state.type === "retire" && from === "specs" && a === "tests") {
      if (!doc) fail(`the retire doc ${state.artifacts?.doc ?? ""} does not exist — write it before leaving specs`);
      const { planOf } = await import("./retire.mjs");
      const ask = (sub) => `ask the user the question \`${gcli("wf")} ${sub}\` prints (AskUserQuestion, exact text and labels)`;
      const plan = planOf(doc);
      if (plan.problems.length) fail(`plan has a problem: ${plan.problems[0]}`);
      if (plan.empty) fail("empty plan: nothing to retire — go on with stage docs");
      if (!pageUrl(state, doc, "plan")) fail(`the plan leaves 'specs' through its published page: ${pageMissing("plan")}`);
      const planProblem = retirePlanApprovalProblem(state);
      if (planProblem === "missing") fail(`no spec approval of ${state.slug}: ${ask("plan-question")}`);
      if (planProblem === "changed")
        fail(`the approval is of another version of the plan: republish the plan page and ${ask("plan-question")}`);
      await refuseIfQueued(state);
      const approval = readSpecApproval();
      specApproved = { fingerprint: approval.fingerprint, interface: approval.interface };
      // retire-lane-llm-speedup AC-14: a subject whose files changed after `plan` goes back untouched.
      const { stalePlan } = await import("./retire.mjs");
      for (const s of stalePlan(root, state, doc)) process.stderr.write(`stale plan: ${s.subject} (${s.ids.join(", ")})\n`);
    }
    if (!isLegacy(state) && from === "specs" && a === "tests" && state.type !== "hotfix" && state.type !== "retire") {
      const problems = checkExamples(doc);
      if (problems.length)
        fail(
          `every AC carries an example table (first column \`ex\`, a column \`${L("column.expected")}…\`) or "**${L("label.noTable")}:** <reason>": ${examplesText(problems)}`
        );
      // Fix test-weight-reduce (AC-13): the tests the item replaces are
      // declared, or `- _(none)_`; a doc without the section is an old item.
      const [replaces] = substituiProblems(doc);
      if (replaces)
        fail(
          `${replaces} — declare each replaced test as \`- \`<path>\` › \`<title>\` — ${L("replaces.by")} AC-n\`, ` +
            `a whole file as \`- \`<path>\` — ${L("replaces.wholeFile")}, ${L("replaces.by")} AC-n\`, or \`- _(${L("placeholder.none")})_\``
        );
      const screens = screensProblem(root, doc);
      if (screens) fail(screens);
      if (!pageUrl(state, doc, "spec"))
        fail(`the spec leaves 'specs' through its published page: ${pageMissing("spec")} (see \`${gcliShort("wf")} protocol pages\`)`);
      const ask = `ask the user the question \`${gcli("wf")} spec-question\` prints (AskUserQuestion, exact text and labels)`;
      const approval = readSpecApproval();
      if (!approval || approval.slug !== state.slug) fail(`no spec approval of ${state.slug}: ${ask}`);
      if (approval.fingerprint !== rowsFingerprint(doc))
        fail(
          `the approval is of another version of the spec (fingerprint ${String(approval.fingerprint).slice(0, 8)}, ` +
            `the doc now has ${rowsFingerprint(doc).slice(0, 8)}): republish the page and ${ask}`
        );
      if (!screensHold(root, doc, approval)) fail(`the approval is of other screens than the ones listed and drawn now: republish the page and ${ask}`);
      specApproved = { fingerprint: approval.fingerprint, interface: approval.interface, ...(approval.screens ? { screens: approval.screens } : {}) };
      // Fix a1-a2-follow-ups (gate round 2): the removals the approved spec
      // shows now, recorded with the approval. What `## Rules` shows depends
      // on one thing the fingerprint does not hold (text between it and
      // `## Specifications`); `removedBySpec` honours only a removal read here
      // too, so deleting such text later never turns a removal on.
      specApprovedRemovals = specRemovals(doc).map((r) => r.path);
      // The rows file is generated here, from the approved doc — by wf, never
      // by an agent.
      const gen = spawnSync(process.execPath, [engineScript(root, "spec-rows.mjs"), "gen"], { cwd: root, encoding: "utf8" });
      if (gen.status !== 0) fail(`spec-rows gen failed: ${(gen.stderr || gen.stdout || "").trim()}`);
    }

    // PL-8 / PL-15: entering implementation. The tests must be red for the
    // right reason, run over the approved rows, and then become read-only.
    let redCheckWaived = null;
    let redResult = null;
    let testLock = null;
    if (from === "tests" && a === "implementation") {
      redCheckWaived = flagValue("--no-red-check");
      if (!redCheckWaived) {
        const { redCheck, QueueExit } = await import("./red-check.mjs");
        let r;
        try {
          r = redCheck(root, doc ?? "");
        } catch (e) {
          // The Go tests ended in the heavy queue (hotfix preemption, memory
          // kill): no verdict, nothing written — the move ends with that exit
          // (fix gate-runs-go-submodule round 2, AC-3).
          if (!(e instanceof QueueExit)) throw e;
          process.stderr.write(`${e.message}\n`);
          await exitAfterFlush(e.exit);
        }
        if (!r.ok) {
          const lines = [
            ...r.wrongReason.map((w) => `  - ${w.ac}: red for the wrong reason (${w.tests.join(", ")}): ${w.message.split("\n")[0]}`),
            ...r.notRed.map((id) => `  - ${id}: its tests already pass — they pin nothing yet`),
            ...r.missing.map((id) => `  - ${id}: no test names it`),
          ];
          fail(`red check failed — every AC test must fail on an assertion or NotImplemented:\n${lines.join("\n")}\nEscape: --no-red-check "<reason>"`);
        }
        redResult = { okAcs: r.okAcs, e2eOnly: r.e2eOnly, dbOnly: r.dbOnly, files: r.files };
      }
      // pipeline-examples-autonomy AC-23 / AC-25: the rows file is what `gen`
      // writes from the doc, and every table has a test that runs over it.
      // The red check's waiver does not cover these: they read text, not runs.
      if (!isLegacy(state) && state.type !== "hotfix") {
        const list = (problems) => problems.map((p) => `  - ${typeof p === "string" ? p : JSON.stringify(p)}`).join("\n");
        const rows = checkRows(root, state);
        if (!rows.ok) fail(`spec-rows check failed — the rows come from the approved spec:\n${list(rows.problems)}`);
        const runners = runnerProblems(root, state);
        if (!runners.ok)
          fail(
            `spec-rows runners: an AC with an example table is tested by a runner over specRows('${state.slug}', '<AC>') ` +
              `that names every \`${L("column.expected")}\` column:\n${list(runners.problems)}`
          );
      }
      // agent-split-token-cut AC-7: the plan is the last refusal of this
      // move — every older check speaks first — and comes before the lock
      // below writes anything.
      refuseWithoutLots(state, doc, "test-writer");
      // Re-entering after a rewind keeps the ORIGINAL lock: its snapshot is
      // the round-1 `weakened` baseline, and replacing it would bless every
      // test edit made in between. Tests written since are locked too.
      // The lock photograph records its fork point (`testLock.base`, AC-9 of
      // gate-followups) and its HEAD (`testLock.head`, gate round 2); a
      // re-entry keeps both with the snapshot.
      testLock = state.testLock
        ? { ...state.testLock, files: [...new Set([...(state.testLock.files ?? []), ...allTestFiles(root)])].sort() }
        : { files: allTestFiles(root), snapshot: await photograph(root), base: await forkBaseNow(root), head: await headNowSafe(root) };
      // AC-44.n: what lock-restore puts back is photographed at EVERY entry —
      // the tests were writable in `tests`, and the old reference would undo
      // what was rewritten there at the first Bash command. The versions the
      // test-owner wrote before the rewind are in that photograph, or were
      // rewritten on purpose: the list starts again.
      if (state.testLock) {
        const restoreRef = await photograph(root);
        if (!restoreRef) fail("could not photograph the tests for the lock (git write-tree failed) — nothing was changed; run it again");
        testLock.restoreRef = restoreRef;
        rmSync(join(root, ".claude", "state", PROTECTED_TESTS), { force: true });
        // A request left pending from before the rewind would make
        // lock-restore leave its file alone (AC-44.r) under the new lock.
        writeStateList(root, "unlock-requests.json", []);
      }
      // Fix gate-runs-go-submodule round 2 (AC-9): the photograph holds the
      // fork as one gitlink, no blob of its files — a locked Go test or
      // testdata file would have nothing to go back to. Each one's version is
      // what is on disk now, kept as a protected version (via "lock").
      const fork = goFork(root);
      if (fork) for (const f of testLock.files) if (f.startsWith(`${fork.dir}/`)) protectVersion(root, f, "lock");
    }

    // gate-convergence-v2 AC-13 / AC-3: entering validation needs an
    // independent preflight judge recorded, and the fix window already
    // measured with `round premutate` (unjustified survivors need
    // --survivors). Only /hotfix is exempt from the premutate requirement;
    // preflight applies to every feature/fix regardless of testScope.
    let preflightWaived = null;
    let premutateWaiverGiven = null;
    if (a === "validation" && from !== "validation" && state.type !== "hotfix" && state.type !== "retire") {
      preflightWaived = flagValue("--no-preflight");
      if (!preflightWaived && !state.models?.preflight) {
        fail(
          "stage validation needs an independent preflight judge run first: run it, then record it with " +
            `\`${gcliShort("wf")} model preflight <model-id>\` (see \`${gcliShort("wf")} protocol implementation\`), or skip on purpose: stage validation --no-preflight "<reason>"`
        );
      }
      if (!premutateExempt(state)) {
        const gate = state.gate || { round: 0, snapshots: [] };
        const pre = gate.premutate;
        let treeHeld = null;
        const treeNow = await photograph(root);
        if (!pre) fail(`stage validation needs the fix window proven first: run \`${gcliShort("wf")} round premutate\`${PREEMPTED_HINT}`);
        // Mechanical first: a failed run has no tree to compare.
        else if (pre.exit === 2)
          fail("`round premutate` failed mechanically — fix it, then run `round premutate` again");
        // 0 on first entry; after a rewind, the round still open (round 1 finding).
        else if (pre.round !== gate.round)
          fail(`stage validation needs \`round premutate\` of the open window (round ${gate.round}) — run it again${PREEMPTED_HINT}`);
        else if (treeNow === null || !(treeHeld = await premutateTreeHolds(root, state, pre.tree, treeNow)).ok)
          fail(`the tree changed since \`round premutate\` — run it again before entering validation${treeHeld?.note ?? ""}${PREEMPTED_HINT}`);
        else if (pre.exit === 1) {
          premutateWaiverGiven = flagValue("--survivors");
          if (!premutateWaiverGiven)
            fail(
              `\`round premutate\` found unjustified survivors — justify them under "## ${L("heading.equivMutants")}", ` +
                'or open validation anyway: stage validation --survivors "<reason>" (the round reuses this premutate and still fails on the survivor)'
            );
        }
      }
    }
    // agent-split-token-cut AC-7: the implementer's plan, after the preflight
    // and premutate refusals above.
    if (from === "implementation" && a === "validation") refuseWithoutLots(state, doc, "implementer");

    // A feature or fix that changes the UI has the design system at hand: its
    // UI tests show at the end of `tests`, its source at the end of `implementation`.
    let designWaived = null;
    if (((from === "tests" && a === "implementation") || (from === "implementation" && a === "validation")) && ["feature", "fix"].includes(state.type)) {
      const ds = (await projectConfig()).designSystem;
      designWaived = flagValue("--no-design-system");
      if (ds && !designWaived && !state.designSystemWaived) {
        const { designFiles, designMissing, designSource } = await import("./design-system.mjs");
        const { changedFiles } = await import("./risk-paths.mjs");
        const ui = designSource(root, state, ds) ? [] : designFiles(changedFiles(root), ds);
        if (ui.length)
          fail(
            `this item changes the UI (${ui.slice(0, 3).join(", ")}${ui.length > 3 ? `, +${ui.length - 3}` : ""}) without the project's design system: ${designMissing(ds)}, ` +
              "check the tests and code against it, then move on. " +
              'Out of reach: --no-design-system "<reason>"'
          );
      }
    }

    // PL-1: the light lane cannot carry a risky change.
    let laneForced = null;
    if (state.type === "hotfix" && a === "validation" && from !== "validation") {
      laneForced = flagValue("--force-lane");
      if (!laneForced) {
        const { tierOf } = await import("./risk-paths.mjs");
        const t = tierOf(root);
        if (t.axes.length)
          fail(
            `this change touches ${t.axes.join(", ")} — too risky for the /hotfix lane; use /fix. ` +
              'For a real incident whose fix IS that change: --force-lane "<reason>"'
          );
      }
    }

    // retire-lane AC-12 / AC-2: a retire moving forward never carries a changed `src`, and enters
    // validation only when its own proof holds (retireProblems) — no preflight, no premutate.
    if (state.type === "retire" && at !== -1 && to > at) {
      // The empty plan owes no proof, only that the diff touches nothing but `docs/` (retireProblems).
      if (emptyJump) {
        const { retireProblems, retireDeps } = await import("./retire.mjs");
        const problems = await retireProblems(root, state, retireDeps);
        if (problems.length) fail(problems.join("; "));
      }
      await refuseIfSrcDirty();
      if (a === "validation") {
        const { retireProblems, retireDeps } = await import("./retire.mjs");
        const problems = await retireProblems(root, state, retireDeps);
        if (problems.length) fail(problems.join("; "));
      }
    }

    if (a === "validation" && from !== "validation") refuseIncompleteEnv("stage validation");

    // retire-lane AC-22: the tests the gate knew redundant go into `## Retirement candidates`
    // before the docs agent is born (a feature or a fix only; the doc is written once).
    if (a === "docs" && (state.type === "feature" || state.type === "fix") && state.artifacts?.doc) {
      const docAbs = join(root, state.artifacts.doc);
      if (existsSync(docAbs)) {
        const { redundantTests } = await import("./gate-mechanic.mjs");
        const { mergeNominations } = await import("./retire.mjs");
        const { changedFiles } = await import("./risk-paths.mjs");
        const before = readFileSync(docAbs, "utf8");
        const merged = mergeNominations(before, redundantTests(root, changedFiles(root), state.slug));
        if (merged.doc !== before) writeFileSync(docAbs, merged.doc);
      }
    }

    state.stage = a;
    if (emptyJump) {
      state.retireEmpty = true;
      process.stderr.write("empty plan: nothing to retire\n");
    }
    if (rewind) state.rewinds = [...(state.rewinds ?? []), { from, to: a, reason: rewind, at: new Date().toISOString() }];
    if (specPageWaived) state.specPageWaived = specPageWaived;
    if (specApproved) state.specApproved = specApproved;
    if (specApprovedRemovals) state.specApprovedRemovals = specApprovedRemovals;
    if (interfaceWaived) state.interfaceWaived = interfaceWaived;
    if (redCheckWaived) state.redCheckWaived = redCheckWaived;
    if (redResult) state.redCheck = redResult;
    if (testLock) state.testLock = testLock;
    if (laneForced) state.laneForced = laneForced;
    if (designWaived) state.designSystemWaived = designWaived;
    if (preflightWaived) state.gate = { ...(state.gate || { round: 0, snapshots: [] }), preflightWaived };
    if (premutateWaiverGiven) {
      const gate = state.gate || { round: 0, snapshots: [] };
      state.gate = {
        ...gate,
        premutateWaivers: [
          ...(gate.premutateWaivers ?? []),
          { round: gate.premutate?.round ?? 0, tree: gate.premutate?.tree ?? null, reason: premutateWaiverGiven },
        ],
      };
    }
    // The lock ends with validation; unlocks do not outlive it either.
    if (a === "docs") clearUnlocks();
    // Real forward progress: clear the no-progress counter and any pending
    // question, so the next stage starts with a full budget of stops.
    delete state.stopRounds;
    delete state.awaitingUser;
    const saved = save(adopt(state));
    await logStageEvent(saved, "stage");
    // pipeline-writes-okf AC-16: once the move into docs is accepted, the
    // bundle is regenerated and stamped; the answer reports it.
    const stamped = a === "docs" ? { okfStamp: okfStampRun() } : {};
    commitSent();
    reply({ ...saved, ...stamped, ...(protocol ? { protocol } : {}) });
    break;
  }
  case "mode": {
    // An item of the old flow still has a mode, and the Stop gate still reads
    // it: it may go on switching it. Nothing else has one.
    const state = readState(root);
    if (state && isLegacy(state)) {
      if (!["pause", "auto"].includes(a)) fail("mode must be 'pause' or 'auto'");
      state.mode = a;
      reply(save(adopt(state)));
      break;
    }
    fail(
      "the pause/auto modes were removed: every item runs by itself from the end of 'specs' " +
        `to the merge question. To end a run that cannot go on: ${gcli("wf")} bail "<reason>"`
    );
    break;
  }
  case "await": {
    const state = readState(root);
    if (!state) fail("no active item");
    // AC-30: specs is the last point of contact with the user. Past it the
    // run does not stop to ask — it goes on, or it ends on the record. An item
    // of the old flow keeps the hand-back it was started with, in every stage.
    if (!isLegacy(state) && state.stage !== "specs")
      fail(
        `await exists only in 'specs' (item is at '${state.stage}'): the run does not stop in the middle. ` +
          `If it cannot go on, end it: ${gcli("wf")} bail "<reason>"`
      );
    if (!a) fail("usage: await <question or reason>");
    // Sanctioned hand-back: worth exactly ONE stop — the Stop gate consumes it.
    // Asking the user is an act of ownership, like `stage`: a conversation
    // that resumes the item in specs adopts it here.
    state.awaitingUser = a;
    reply(save(adopt(state)));
    break;
  }
  case "bail": {
    // AC-31: end the run from above. Straight to docs, so the item still
    // closes in a published page — one that says DO NOT MERGE and why.
    const state = readState(root);
    if (!state) fail("no active item");
    if (!["tests", "implementation", "validation"].includes(state.stage))
      fail(
        `bail ends a run in 'tests', 'implementation' or 'validation' (item is at '${state.stage}')` +
          (state.stage === "docs" ? " — in docs, publish the summary page and run `finish`" : "")
      );
    const reason = String(a ?? "").trim().slice(0, 300);
    if (!reason) fail('usage: bail "<reason>" — the reason is the first line of the page decision');
    // token-diet AC-4: the run lands in docs, so the reply carries the docs
    // slices like a `stage docs` would — read before anything is written.
    const protocol = await protocolFor(state.type, "docs");
    state.bail = { stage: state.stage, reason, at: new Date().toISOString() };
    state.stage = "docs";
    clearUnlocks();
    delete state.stopRounds;
    delete state.awaitingUser;
    delete state.heavyWait;
    save(adopt(state));
    await logStageEvent(state, "bail");
    rmSync(join(stateDir(root), "mem-resumes.json"), { force: true });
    // This worktree's own heavy step (queued or running) ends with the run
    // and frees its slot; another worktree's is never touched.
    let stopped = 0;
    try {
      const { stopWorktreeSteps } = await import("./heavy-slot.mjs");
      stopped = stopWorktreeSteps(root) ?? 0;
    } catch (e) {
      process.stderr.write(`wf: bail recorded, but the heavy step of this worktree could not be stopped: ${e.message}\n`);
    }
    commitSent();
    line({ bailed: state.item, ...state.bail, heavyStepsStopped: stopped, ...(protocol ? { protocol } : {}) });
    break;
  }
  case "page": {
    // A published page is recorded here, never linked from the doc: it is deleted after the merge.
    const state = readState(root);
    if (!state) fail("no active item: a page belongs to an item");
    const kinds = pageKindsOf(state.type);
    if (!kinds.includes(a)) fail(`page takes ${kinds.join("|")} for a ${state.type} (got '${a ?? ""}')`);
    if (!isPageUrl(b)) fail(`page needs the claude.ai link of the published page (got '${b ?? ""}')`);
    if (argvRest.length > 2) fail(`page takes a kind and one link: '${argvRest.slice(2).join(" ")}' is extra`);
    state.pages = { ...(state.pages ?? {}), [a]: b };
    save(state);
    reply({ page: a, url: b });
    break;
  }
  case "screens": {
    // The drawings of the screens the spec lists, kept for the approval and for whoever builds them.
    const state = readState(root);
    if (!state) fail("no active item: the screens belong to an item");
    if (state.stage !== "specs" || !["feature", "fix"].includes(state.type))
      fail(`the screens are drawn in the 'specs' stage of a /feature or /fix (this ${state.type} is at '${state.stage}')`);
    // No file: how to draw them. Asked for, so that an item without UI never reads it.
    if (!argvRest.length) {
      process.stdout.write(`${screensNote()}\n`);
      break;
    }
    if (argvRest.length !== 1) fail("usage: screens [<file.html>]");
    const doc = readDoc(state);
    if (!doc) fail(`the spec doc ${state.artifacts?.doc ?? ""} does not exist`);
    const r = saveScreens(root, doc, a);
    if (r.error) fail(`screens: ${r.error}`);
    // The published page shows older drawings: its link counts again once recorded after a republish.
    const republish = state.pages?.spec;
    if (republish) {
      delete state.pages.spec;
      save(state);
    }
    reply({ screens: r.screens, file: SCREENS_FILE, ...(republish ? { republish } : {}) });
    break;
  }
  case "design-system": {
    // The files of the project's design system, handed over by the agent that can open the artifact.
    const state = readState(root);
    if (!state) fail("no active item: the design system is brought into an item");
    const ds = (await projectConfig()).designSystem;
    if (!ds) fail("gated.config.json names no designSystem");
    if (ds.dir) fail(`the design system is the directory ${ds.dir}/ of the repository: nothing to bring`);
    const { DESIGN_DIR, importDesign, useDesign } = await import("./design-system.mjs");
    let r;
    if (a === "use" && argvRest.length === 2) r = useDesign(root, ds, b);
    else if (a === "import" && argvRest.length === 3) r = importDesign(root, ds, b, c);
    else fail("usage: design-system use <version> | design-system import <dir> <version>");
    if (r.error) fail(`design-system: ${r.error}`);
    state.designSystem = r.record;
    delete state.designSystemWaived;
    save(state);
    reply({ designSystem: r.record, dir: DESIGN_DIR });
    break;
  }
  case "spec-question": {
    // AC-8: the exact question whose answer approves the spec. Printed here so
    // the agent never words it — answer-gate.mjs rebuilds it and compares.
    const waiverGiven = await noInterviewReason();
    const state = readState(root);
    const doc = state ? readDoc(state) : null;
    const why = specQuestionRefusal(state, doc, root);
    if (why) fail(`spec-question: ${why}`);
    // pipeline-writes-okf AC-14: after the refusals above, a doc the
    // validator would flag with a blocking rule — the `docs` stage would
    // rewrite the approved sections, or the `finish` would refuse what only
    // an edit of them fixes.
    const blockers = await okfSpecBlockers(state);
    if (blockers.length)
      fail(
        `spec-question: invalid OKF bundle — ${state.artifacts?.doc ?? "the item doc"} breaks rules that would force an edit ` +
          `of the frozen sections:\n${blockers.map((b) => `  - ${b}`).join("\n")}\n` +
          "Fix the doc (a valid frontmatter, root-absolute links to docs that exist — a doc still to be written goes in code —, " +
          "no personal data) and ask again"
      );
    // specs-ask-many-questions: a marked item also needs a valid register (AC-9..AC-11).
    const interview = state.interview === 1 ? interviewRefusal(state, doc, root, { waived: waiverGiven ?? undefined }) : null;
    if (interview) fail(`spec-question: ${interview}`);
    recordWaiver(state, waiverGiven);
    line(specQuestionFor(state, doc, root));
    break;
  }
  case "plan-question": {
    // retire-lane-llm-speedup AC-10: the one question of a /retire in `specs`, printed here so the
    // agent never words it; the answer hook rebuilds it and compares. `spec-question` keeps refusing a retire.
    const R = await import("./retire.mjs");
    const waiverGiven = await noInterviewReason();
    const state = readState(root);
    const doc = state ? readDoc(state) : null;
    const why = R.planQuestionRefusal(state, doc, { root });
    if (why) fail(`${cmd}: ${why}`);
    // The plan question freezes `## Specifications`: it checks the bundle, then the interview lock.
    const blockers = await okfSpecBlockers(state);
    if (blockers.length)
      fail(
        `${cmd}: invalid OKF bundle — ${state.artifacts?.doc ?? "the item doc"} breaks rules that would force an edit ` +
          `of the frozen sections:\n${blockers.map((b) => `  - ${b}`).join("\n")}\n` +
          "Fix the doc (a valid frontmatter, root-absolute links to docs that exist — a doc still to be written goes in code —, " +
          "no personal data) and ask again"
      );
    const interview = state.interview === 1 ? interviewRefusal(state, doc, root, { waived: waiverGiven ?? undefined }) : null;
    if (interview) fail(`${cmd}: ${interview}`);
    recordWaiver(state, waiverGiven);
    line(R.planQuestionFor(state, doc, root));
    break;
  }
  case "questions": {
    // specs-ask-many-questions AC-17: the interview of the active item, for the spec page.
    const state = readState(root);
    if (!state) fail("questions: no active item");
    const { unreadable } = readInterviewState(root, state);
    if (unreadable.length) fail(`questions: interview state unreadable: ${unreadable.join(", ")}`);
    line(interviewReport(state, state.interview === 1 ? readDoc(state) : null, root));
    break;
  }
  case "merge-question": {
    // AC-15: what is being approved — this branch, at this commit, with this
    // page verdict. `branch --show-current`, not `rev-parse --abbrev-ref`: a
    // tag of the same name turns the latter into `heads/<name>`. Empty when
    // detached.
    const branch = a ?? gitOut(["branch", "--show-current"]);
    if (!branch) fail("merge-question: no branch checked out here (detached HEAD) — name it: merge-question <branch>");
    // fix branch-first-mainline AC-5: an item worked on the mainline by the
    // user's waiver has no branch to merge. `finish` archives the state, and
    // the merge question comes after it: the item of this tree is the active
    // one, else the last one this conversation archived here (treeItemOn).
    if (a === undefined && isMainline(branch)) {
      const item = treeItemOn(branch);
      const on = item?.mainlineWaived?.branch;
      if (on)
        fail(
          `merge-question: item "${item.item ?? item.slug}" ran on ${on} by user waiver — its commits are already on ${on}, nothing to merge. ` +
            "Show the page link; there is no merge question to ask for it — " +
            "merging another item? name its branch: merge-question <branch>"
        );
    }
    if (branch === "development" || branch === "main")
      fail(`merge-question: ${branch} is where item branches are merged, not an item branch — run it in the item's worktree, or name the branch`);
    const sha = gitOut(["rev-parse", "--verify", "-q", `refs/heads/${branch}^{commit}`]);
    if (!sha) fail(`merge-question: branch "${branch}" not found`);
    const { pageDecision, mergeResultOkf, readChecksRefusal, branchBase } = await import("./merge-approved.mjs");
    // The branch the item merges into: its recorded base (a /hotfix sent to main), else branches.base.
    const target = branchBase(root, branch);
    if (target.problem) fail(`merge-question: ${branch}: ${target.problem}`);
    const base = target.base;
    // fix merge-question-asked-twice AC-3: refuse to ask for a merge that would
    // conflict where the resolver does not reach. Read-only (merge-tree and
    // the object database): refs, index and work tree stay as they are.
    if (!gitOut(["rev-parse", "--verify", "-q", `refs/heads/${base}^{commit}`]))
      fail(`merge-question: no local branch \`${base}\` here — the merge cannot be computed against it`);
    let merged;
    try {
      merged = mergeResultOkf(root, sha, base);
    } catch (e) {
      fail(`merge-question: the merge of ${branch} into ${base} could not be computed (${String(e.message).split("\n")[0]})`);
    }
    if (merged.conflict)
      fail(
        `merge-question: merging ${branch} into ${base} would conflict in files the resolver does not handle: ${merged.okfUnresolved.join(", ")}. ` +
          `In the item's worktree: merge \`${base}\`, resolve those files, run \`` + okfMigrateCli() + " --stamp`, commit, and run `merge-question` again"
      );
    line(mergeQuestionFor(branch, sha, pageDecision(root, branch) ?? "unavailable", readChecksRefusal(root, branch, sha), base));
    break;
  }
  case "resume": {
    // token-cut AC-4..AC-6: `resume` = the main agent's next step; `resume
    // --slices` = the stage agent's first command (records the caller in
    // `state.stageAgents`). Recipient recording lives in addRecipient()
    // (stage-resume.mjs); the `--recipient` flag is read right here.
    const state = readState(root);
    if (!state) fail("no active item");
    const R = await import("./stage-resume.mjs");
    if (args.includes("--slices")) {
      if (state.type === "hotfix") fail("resume --slices is not for a /hotfix item");
      if (state.stage === "specs" || state.stage === "done")
        fail(`resume --slices is for a stage agent of tests..docs; the item is in '${state.stage}'`);
      const sess = currentSession();
      if (sess && state.session && state.session !== sess)
        fail("this item belongs to another session; the main agent must run `resume` first");
      const ri = args.indexOf("--recipient");
      const who = RECIPIENT ?? (ri === -1 ? null : args[ri + 1]);
      if (!RECIPIENT && ri !== -1 && (!who || who.startsWith("--"))) fail("--recipient needs a name");
      const protocol = await protocolFor(state.type, state.stage, "whole");
      const { record } = R.addRecipient(state, state.stage, who);
      state.stageAgents = record;
      save(state);
      // forget what this caller held, then mark the slices printed here as sent
      if (RECIPIENT) {
        clearSent(root, RECIPIENT);
        if (protocol) commitSent();
      }
      line({
        item: state.item,
        type: state.type,
        stage: state.stage,
        root,
        doc: state.artifacts?.doc ?? null,
        round: state.gate?.round ?? 0,
        recipients: record.recipients.length,
        launches: record.launches,
        ...(state.type === "retire" ? { skill: ".claude/skills/retire/SKILL.md" } : {}),
        ...(protocol ? { protocol } : {}),
      });
      break;
    }
    if (RECIPIENT) clearSent(root, RECIPIENT); // a resumed context holds nothing
    const approved =
      state.stage === "specs" &&
      state.type !== "hotfix" &&
      (state.type === "retire" ? !retirePlanApprovalProblem(state) : specApprovalHolds(state));
    const emptyPlan = state.type === "retire" && state.stage === "specs" ? (await emptyRetirePlan(state)).empty : false;
    const { record, recipients, launches, ...decided } = R.decide(state, { approved, emptyPlan });
    let tail = decided;
    // A deferred item waiting in the queue (or behind an unreadable queue) is not
    // moved on by the day session: the same door `stage tests` keeps shut.
    if (state.stage === "specs" && state.type !== "hotfix" && state.deferred) {
      const N = await import("./night-run.mjs");
      let at;
      let hold = false;
      try {
        const mine = N.readNightQueue({ cwd: root }).entries.find((x) => sameRoot(x) && x.status === "queued");
        if (mine) {
          hold = true;
          at = mine.at;
        }
      } catch {
        hold = true;
        at = null;
      }
      if (hold) tail = { action: "deferred", at };
    }
    if (record) state.stageAgents = record;
    // cascade AC-5: the model handed to the runner is recorded as it is handed out — with the
    // stage record decide() returns (a counted launch, or the docs respawn of this launch count),
    // never a second time for the same position.
    const handsRunner = Boolean(record) && (tail.action === "spawn-stage" || (tail.action === "publish-summary" && tail.respawn === true));
    if (handsRunner && tail.model) {
      state.cascade = state.cascade && typeof state.cascade === "object" ? state.cascade : {};
      state.cascade.runner = state.cascade.runner && typeof state.cascade.runner === "object" ? state.cascade.runner : {};
      const seen = Array.isArray(state.cascade.runner[state.stage]) ? state.cascade.runner[state.stage] : [];
      state.cascade.runner[state.stage] = [...seen, tail.model];
    }
    if (record || handsRunner || currentSession()) save(adopt(state));
    const doc = state.artifacts?.doc ?? null;
    const withBrief =
      tail.action === "spawn-stage" || (tail.action === "publish-summary" && tail.respawn === true)
        ? { agent: agentType("pipeline-stage"), brief: R.briefFor({ item: state.item, stage: state.stage, root, doc }) }
        : {};
    line({
      item: state.item,
      type: state.type,
      stage: state.stage,
      root,
      doc,
      round: state.gate?.round ?? 0,
      recipients,
      launches,
      ...tail,
      ...withBrief,
    });
    break;
  }
  case "defer": {
    const state = readState(root);
    if (!state) fail("no active item");
    const N = await import("./night-run.mjs");
    const queueFail = (e) => (e?.noop ? null : fail(e.message));
    if (a === "--cancel") {
      let removed = false;
      try {
        N.writeNightQueue((entries) => {
          const mine = entries.filter(sameRoot).find((x) => x.status === "queued" || x.status === "running");
          if (mine?.status === "running") throw new Error("the night run already started");
          if (!mine) {
            if (!state.deferred) throw new Error("item is not in the queue");
            throw Object.assign(new Error("noop"), { noop: true });
          }
          removed = true;
          return entries.filter((x) => x !== mine);
        }, { cwd: root });
      } catch (e) {
        queueFail(e);
      }
      delete state.deferred;
      save(state);
      line({ cancelled: state.item, removed, root });
      break;
    }
    if (isLegacy(state)) fail("item of the old flow");
    if (state.stage !== "specs" || state.type === "hotfix") fail("defer only in specs, after the approval");
    if (state.type === "retire") {
      // retire-lane-llm-speedup AC-12: the plan, approved and as approved.
      if (retirePlanApprovalProblem(state)) fail("approve the plan before deferring");
    } else if (!specApprovalHolds(state)) fail("approve the spec before deferring");
    if (!args.includes("--at") || !args[args.indexOf("--at") + 1] || args[args.indexOf("--at") + 1].startsWith("--"))
      fail('usage: defer --at <HH:MM | "YYYY-MM-DD HH:MM" | now>');
    let when;
    try {
      when = N.parseAt(args[args.indexOf("--at") + 1]);
    } catch (e) {
      fail(e.message);
    }
    const at = when.toISOString();
    let position = 0;
    // State first, queue second: once the queue write lands, the night session may
    // already own the state, so no save happens after it (only the revert on failure).
    const hadDeferred = Object.hasOwn(state, "deferred");
    const prevDeferred = state.deferred;
    state.deferred = { at };
    save(state);
    try {
      N.writeNightQueue((entries) => {
        const i = entries.findIndex(sameRoot);
        if (i !== -1 && entries[i].status === "running") throw new Error("the night run already started");
        if (i !== -1 && entries[i].status === "queued") {
          entries[i] = { ...entries[i], at };
          position = i + 1;
          return entries;
        }
        const next = entries.filter((x) => !sameRoot(x));
        next.push({ slug: state.slug ?? state.item, root: realpathSync(root), at, status: "queued", nudges: 0 });
        position = next.length;
        return next;
      }, { cwd: root });
    } catch (e) {
      // The revert undoes only the `deferred` this command wrote, on the state as it is NOW:
      // while defer waited for queue.lock the night session may have written it (a `running`
      // entry is its run), and the copy read at the start would overwrite that. A `deferred`
      // someone else wrote since is theirs, not ours to undo; an unreadable state is left alone.
      const current = readState(root);
      if (current && current.deferred?.at === at) {
        if (hadDeferred) current.deferred = prevDeferred;
        else delete current.deferred;
        save(current);
      }
      queueFail(e);
    }
    line({ deferred: state.slug ?? state.item, at, position });
    break;
  }
  case "get": {
    const state = readState(root);
    if (!state) fail("no active item");
    out(state);
    break;
  }
  case "protocol": {
    // token-diet AC-3: plain text, never JSON — the slice asked for, exactly
    // as its file holds it; without an id, one line per slice in SLICE_IDS
    // order (`<id> <bytes> <first line>`), ` *` on the slices of the active
    // item's stage. The id is exact and case-sensitive; no item is needed.
    const again = RECIPIENT !== null && args[2] === "--again" && a !== undefined && a !== "--again";
    if (args.length > (again ? 3 : 2) || (RECIPIENT && a === "--again")) fail("usage: protocol [<id>]");
    const { SLICE_IDS, sliceText, stageSlices } = await import("./protocol-slices.mjs");
    const read = (id) => {
      try {
        return sliceText(root, id);
      } catch (e) {
        return fail(e.message);
      }
    };
    if (a !== undefined) {
      if (!SLICE_IDS.includes(a)) fail(`unknown slice ${a} (known: ${SLICE_IDS.join(", ")})`);
      const text = read(a);
      if (!RECIPIENT) {
        process.stdout.write(text);
        break;
      }
      const reg = readSent(root, RECIPIENT);
      const sha = sha256(text);
      if (!again && reg[a]?.sha === sha) {
        process.stdout.write(`protocol ${a}: unchanged since it was sent to this context — ${gcli("wf")} protocol ${a} --again prints it again\n`);
        writeSent(root, RECIPIENT, reg);
        break;
      }
      process.stdout.write(text);
      writeSent(root, RECIPIENT, { ...reg, [a]: { sha, at: new Date().toISOString() } });
      break;
    }
    const state = readState(root);
    const marked = state && state.stage !== "done" ? (stageSlices(state.type, state.stage)?.slices ?? []) : [];
    const lines = SLICE_IDS.map((id) => {
      const text = read(id);
      return `${id} ${Buffer.byteLength(text)} ${text.split("\n")[0]}${marked.includes(id) ? " *" : ""}`;
    });
    process.stdout.write(`${lines.join("\n")}\n`);
    break;
  }
  case "round": {
    const state = readState(root);
    if (!state) fail("no active item");
    const cap = capFor(state.type);
    const gate = state.gate || { round: 0, snapshots: [] };
    if (a === "get" && b === undefined) {
      out({ round: gate.round, cap, snapshots: gate.snapshots });
      break;
    }
    // gate-convergence-v2 AC-2: the fixer proves its own fix BEFORE the round
    // is opened. Runs gate-mutate.mjs --pending, prints its output verbatim,
    // and records the proof so `stage validation` / `round start` can check it.
    if (a === "premutate") {
      // docs too: a docs → validation rewind needs the proof of that tree.
      if (!["implementation", "validation", "docs"].includes(state.stage))
        fail(`round premutate only runs at stage 'implementation', 'validation' or 'docs' (item is at '${state.stage}')`);
      // feature mutate-only-what-changed AC-10: the rewind count this proof was
      // made under, read BEFORE gate-mutate runs. A `--rewind` that lands while
      // it runs is then not in the record, and the next premutate is full
      // (gate-mutate › fullRunReason `rewind`) instead of carrying this proof.
      refuseIncompleteEnv("round premutate");
      const rewinds = Array.isArray(state.rewinds) ? state.rewinds.length : 0;
      // AC-16: a ticket made from here on is what tells a real preemption from
      // a 75 printed by anything else.
      const calledAt = Date.now();
      // stderr streams live: gate-mutate's queue wait line (heavy-step-queue
      // AC-16) must reach the caller while it waits, not after it exits.
      const r = spawnSync("node", [engineScript(root, "gate-mutate.mjs"), "--pending"], {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 256 * 1024 * 1024,
        env: process.env,
        stdio: ["ignore", "pipe", "inherit"],
      });
      let result = null;
      try {
        result = JSON.parse(r.stdout);
      } catch {
        /* relayed as-is below; result stays null */
      }
      const exit = r.status ?? 1;
      // fix heavy-queue-hotfix-priority-preempt (AC-16): preempted by a hotfix
      // — exit 75 AND a `mutate` ticket of this worktree made during the call.
      // Nothing is recorded (the proof stays as it was) and wf exits 75: the
      // agent runs the same command again. A 75 without that ticket is
      // recorded like any other exit.
      // fix heavy-step-oom-auto-resume (AC-10): the step was killed for memory
      // inside the slot — nothing is recorded, no round is spent.
      const { HEAVY_MEM_KILLED_EXIT } = await import("./heavy-slot.mjs");
      if (exit === HEAVY_MEM_KILLED_EXIT) {
        process.stdout.write(r.stdout || "");
        process.stderr.write(
          `wf: round premutate was killed by memory pressure (exit ${HEAVY_MEM_KILLED_EXIT}) — nothing was recorded; run heavy-slot.mjs wait-mem --step premutate, then wf.mjs round premutate again (no round is spent)\n`
        );
        await exitAfterFlush(HEAVY_MEM_KILLED_EXIT);
      }
      if (exit === HEAVY_PREEMPTED) {
        let ticket = null;
        try {
          const { heavyPreemptTicket } = await import("./heavy-slot.mjs");
          ticket = heavyPreemptTicket(root, "mutate", calledAt);
        } catch {
          ticket = null;
        }
        if (ticket) {
          process.stdout.write(r.stdout || "");
          process.stderr.write(
            `wf: round premutate was preempted by a hotfix (exit 75) — nothing was recorded; run \`${gcliShort("wf")} round premutate\` again (no round is spent)\n`
          );
          await exitAfterFlush(HEAVY_PREEMPTED);
        }
      }
      // Stryker can run for minutes: another wf command may have written the
      // state meanwhile (model, tier, bail). Re-read and set only this key.
      // Abandoned or finished meanwhile: saving would resurrect it (round 2).
      // Recorded BEFORE the JSON is relayed: a reader that stops reading (or
      // closes) mid-relay never leaves the proof unrecorded.
      const fresh = readState(root);
      const active = Boolean(fresh) && fresh.item === state.item;
      if (active) {
        fresh.gate = { ...(fresh.gate || gate), premutate: { round: gate.round, tree: result?.tree ?? null, exit, rewinds, result } };
        save(adopt(fresh));
      }
      process.stdout.write(r.stdout || "");
      if (!active) process.stderr.write(`item '${state.item}' is no longer active — the premutate result was not recorded\n`);
      await exitAfterFlush(exit);
    }
    // gate-convergence-v2 AC-10: a round lost to infrastructure (Stryker
    // timeout, registry 401, missing env) is re-run in place, once per round.
    // Only config or environment may change (an allow-list, user decision
    // 28/09): anything else outside docs/ — source, tests, hooks, schema,
    // migrations, protocol, scripts — is a fix, and a fix opens the next round.
    if (a === "retry") {
      if (!b) fail('usage: round retry "<reason>" — the reason is listed on the summary page');
      if (state.stage !== "validation")
        fail(`round retry only runs at stage 'validation' (item is at '${state.stage}')`);
      if (!gate.round) fail("round retry needs an open round — open it with `round start`");
      const retries = gate.retries ?? [];
      if (retries.some((r) => r.round === gate.round))
        fail(`round ${gate.round} was already retried once — a second failure is a finding, not a flake`);
      const { snapshotTree, driftSince, forkBase, headNow } = await import("./gate-diff.mjs");
      const current = gate.snapshots[gate.round - 1];
      const fixes = driftSince(root, current).filter((p) => !p.startsWith("docs/") && !RETRY_CONFIG.test(p));
      if (fixes.length)
        fail(
          `round retry re-runs the same round: only config or environment may change, not ${fixes.join(", ")} ` +
            "— a fix opens the next round with `round start`"
        );
      refuseIncompleteEnv("round retry");
      let snapshot;
      try {
        snapshot = snapshotTree(root);
      } catch (e) {
        fail(`could not photograph the tree: ${e.message}`);
      }
      const snapshots = [...gate.snapshots.slice(0, -1), snapshot];
      // The new photograph's fork point and HEAD replace the round's (AC-9 of gate-followups).
      const bases = basesWith(gate.bases, gate.round - 1, forkBase(root));
      const heads = basesWith(gate.heads, gate.round - 1, headNow(root));
      state.gate = { ...gate, snapshots, bases, heads, retries: [...retries, { round: gate.round, reason: b }] };
      save(adopt(state));
      out({
        round: gate.round,
        cap,
        snapshot,
        previous: gate.snapshots[gate.round - 2] ?? null,
        ...roundRoles(gate.round, cap),
        retry: true,
      });
      break;
    }
    if (a !== "start") fail("usage: round <start|get|premutate|retry>");
    let survivorsReason = null;
    if (b !== undefined) {
      if (b !== "--survivors")
        fail('round start takes no arguments — the cap cannot be extended (except: round start --survivors "<reason>")');
      survivorsReason = c;
      if (!survivorsReason) fail('--survivors needs a reason: round start --survivors "<reason>"');
      if (args.length > 4)
        fail('round start takes only --survivors "<reason>" — the cap cannot be extended');
    }
    if (state.stage !== "validation")
      fail(`round start only runs at stage 'validation' (item is at '${state.stage}')`);
    if (gate.round >= cap)
      fail(
        `ROUND CAP REACHED (${gate.round}/${cap}). Write the surviving findings into the doc's ` +
          "deferred work, advance to docs and report the verdict — the user decides. The cap cannot be extended."
      );
    refuseIncompleteEnv("round start");
    // The photograph is what round N+1 diffs against: the fix diff is N-1 → N.
    // Imported lazily so the other commands keep working from a copy of
    // wf.mjs + state.mjs alone.
    const { snapshotTree, forkBase, headNow } = await import("./gate-diff.mjs");
    let snapshot;
    try {
      snapshot = snapshotTree(root);
    } catch (e) {
      fail(`could not photograph the tree: ${e.message}`);
    }
    // Fix gate-followups (AC-9): the fork point of this photograph's moment,
    // and its HEAD (gate round 2).
    const base = forkBase(root);
    const head = headNow(root);
    // gate-convergence-v2 AC-4: opening round N needs `round premutate` of
    // THIS window (round N-1, same tree this photograph takes) — the fixer's
    // own proof, checked again because the code can move between `stage
    // validation` and `round start`.
    // A waiver counts only for the proof it was given on: same window, same
    // tree. An earlier waiver never excuses survivors of a later edit.
    const premutate = gate.premutate;
    let treeHeld = null;
    const waived = (p) =>
      (gate.premutateWaivers ?? []).some((w) => w.round === p.round && w.tree === p.tree);
    if (!premutateExempt(state)) {
      if (!premutate) fail(`round start needs the fix window proven first: run \`${gcliShort("wf")} round premutate\`${PREEMPTED_HINT}`);
      else if (premutate.exit === 2)
        fail(`\`round premutate\` failed mechanically — fix it, then run \`${gcliShort("wf")} round premutate\` again`);
      else if (premutate.round !== gate.round)
        fail(`round start needs a fresh \`round premutate\` of this window — run \`${gcliShort("wf")} round premutate\` again${PREEMPTED_HINT}`);
      else if (!(treeHeld = await premutateTreeHolds(root, state, premutate.tree, snapshot)).ok)
        fail(`the tree changed since \`round premutate\` — run \`${gcliShort("wf")} round premutate\` again before opening the round${treeHeld.note}${PREEMPTED_HINT}`);
      else if (premutate.exit === 1 && !survivorsReason && !waived(premutate))
        fail(
          `\`round premutate\` found unjustified survivors — justify them under "## ${L("heading.equivMutants")}", ` +
            'or open the round anyway: round start --survivors "<reason>" (the round reuses this premutate and still fails on the survivor)'
        );
    }
    const round = gate.round + 1;
    const previous = gate.snapshots[gate.snapshots.length - 1] ?? null;
    // Same tree as last round: nothing was fixed, and the round would review
    // an empty fix diff while spending one of the capped rounds.
    if (previous && snapshot === previous)
      fail(
        `nothing changed since round ${gate.round} — make the fixes, then open the round ` +
          "(no round was counted)"
      );
    // A waiver is recorded only for survivors it actually lets through.
    const premutateWaivers = survivorsReason && premutate?.exit === 1 && !waived(premutate)
      ? [...(gate.premutateWaivers ?? []), { round: premutate.round, tree: premutate.tree, reason: survivorsReason }]
      : gate.premutateWaivers ?? [];
    // token-diet AC-18: round 1 decides the lens fold, once; rounds 2–3 keep
    // the decision even when the ledger grew meanwhile (`round retry` never
    // touches it).
    const fold = round === 1 ? await decideFold(state) : gate.fold;
    state.gate = {
      ...gate,
      round,
      snapshots: [...gate.snapshots, snapshot],
      bases: basesWith(gate.bases, round - 1, base),
      heads: basesWith(gate.heads, round - 1, head),
      premutateWaivers,
      ...(fold ? { fold } : {}),
    };
    save(adopt(state));
    await logStageEvent(state, "round", "validation");
    out({ round, cap, snapshot, previous, ...roundRoles(round, cap), ...(fold ? { fold } : {}) });
    break;
  }
  // Hotfix sync-development-at-gate: the item receives `development` by a
  // real merge (sync.mjs). The lock's restore reference takes the tests only
  // `development` changed, the open round's photograph is taken again when it
  // still showed the tree, and every sync is recorded for the page.
  case "sync": {
    const state = readState(root);
    if (!state) fail("no active item");
    if (a !== undefined) fail(`sync takes no arguments — it merges refs/heads/${baseOf(root)} (the item's base) into the item's branch`);
    const { syncDevelopment, withSyncRow, syncRow } = await import("./sync.mjs");
    const r = await syncDevelopment(root, state);
    if (r.refused) fail(r.refused);
    if (r.sync === "up-to-date") {
      out(r);
      break;
    }
    const gate = state.gate;
    if (r.restoreRef) state.testLock = { ...state.testLock, restoreRef: r.restoreRef };
    if (gate && r.round)
      state.gate = {
        ...gate,
        snapshots: [...gate.snapshots.slice(0, -1), r.round.snapshot],
        bases: basesWith(gate.bases, gate.round - 1, r.round.base),
        heads: basesWith(gate.heads, gate.round - 1, r.round.head),
      };
    if (r.premutateDropped) {
      state.gate = { ...state.gate };
      delete state.gate.premutate;
    }
    const rephotographed = Boolean(gate && r.round);
    state.syncs = [
      ...(state.syncs ?? []),
      {
        at: new Date().toISOString(),
        stage: state.stage,
        round: gate?.round ?? 0,
        from: r.from,
        to: r.to,
        head: r.head,
        accepted: r.accepted.length,
        kept: r.kept,
        rephotographed,
        premutateDropped: r.premutateDropped,
      },
    ];
    save(adopt(state));
    // The line in `Gate rounds`, when the item doc has that table.
    let docRow = false;
    const docRel = state.artifacts?.doc;
    const withRow = docRel ? withSyncRow(readDoc(state) ?? "", syncRow(r, gate?.round ?? 0)) : null;
    if (withRow !== null) {
      writeFileSync(join(root, docRel), withRow);
      docRow = true;
    }
    out({
      sync: r.sync,
      from: r.from,
      to: r.to,
      head: r.head,
      accepted: r.accepted,
      kept: r.kept,
      rephotographed,
      premutateDropped: r.premutateDropped,
      docRow,
      next: [
        ...(rephotographed ? [`round ${gate.round} was photographed again (no round spent): re-run its mechanic`] : []),
        ...(r.premutateDropped ? [`a Stryker config changed: run \`${gcliShort("wf")} round premutate\` again`] : []),
        ...(r.kept.length ? [`both sides changed ${r.kept.join(", ")}: the item's version stayed — \`${gcliShort("wf")} unlock-request <file> "<why>"\` and the test-owner brings development's change in`] : []),
      ],
    });
    break;
  }
  case "tier": {
    // PL-2: the tier comes from the diff, not from a judgement call.
    const state = readState(root);
    if (!state) fail("no active item");
    const { tierOf } = await import("./risk-paths.mjs");
    const t = tierOf(root);
    state.gate = { ...(state.gate || { round: 0, snapshots: [] }), tier: t.tier, axes: t.axes };
    save(state);
    out(t);
    break;
  }
  case "model": {
    // PL-24: agents run on family aliases; record the concrete model each ran,
    // and (fix agent-effort-reduce AC-4) the effort its agent file declares —
    // `efforts[<role>]`, read from the frontmatter now, in the same save.
    const state = readState(root);
    if (!state) fail("no active item");
    const effortAt = args.indexOf("--effort");
    if (!a || !b || a.startsWith("--") || b.startsWith("--") || (effortAt >= 0 && effortAt === args.length - 1)) {
      fail("usage: model <role> <model-id> [--effort <low|medium|high|xhigh|max>]");
    }
    const mod = await effortModule();
    const PINNED_ROLES = mod?.PINNED_ROLES ?? {};
    const pinned = Object.hasOwn(PINNED_ROLES, a) ? PINNED_ROLES[a] : null;
    const given = effortAt >= 0 ? args[effortAt + 1] : null;
    if (pinned && !/opus/i.test(b)) fail(`model ${b} is not Opus: ${a} runs on Opus`);
    if (pinned && given === null) fail(`--effort required for ${a} (${pinned.effort})`);
    if (given !== null && !["low", "medium", "high", "xhigh", "max"].includes(given)) {
      fail(`invalid effort "${given}": use low, medium, high, xhigh or max`);
    }
    if (pinned && given !== pinned.effort) fail(`effort must be ${pinned.effort} for ${a}`);
    const effort = given ?? mod?.effortOf(root, a) ?? "unknown";
    state.models = { ...(state.models || {}), [a]: b };
    state.efforts = { ...(isRecord(state.efforts) ? state.efforts : {}), [a]: effort };
    const saved = save(state);
    // token-diet AC-13: a lens role is a run of that lens in the ledger.
    await recordLensRun(saved, a);
    reply(saved);
    break;
  }
  case "lots": {
    // Feature agent-split-token-cut AC-6: the plan is validated whole and
    // replaces the role's previous one; a refusal records nothing.
    const state = readState(root);
    if (!state) fail("no active item");
    if (!LOT_ROLES.includes(a) || !b || args.length > 3) fail("usage: lots <implementer|test-writer> <plan.json>");
    let plan;
    try {
      plan = JSON.parse(readFileSync(resolve(process.cwd(), b), "utf8"));
    } catch (e) {
      fail(`unreadable plan: ${b} (${e?.code ?? "not JSON"})`);
    }
    const v = validateLots(plan, { ...specIdsOf(readDoc(state) ?? ""), role: a, stage: state.stage, root });
    if (!v.ok) fail(`lots ${a}: ${v.error}`);
    state.lots = { ...(isRecord(state.lots) ? state.lots : {}), [a]: cleanLots(plan) };
    save(state);
    line({ lots: a, runs: plan.length, modes: plan.map((r) => `${r.id} ${r.mode}`), root });
    break;
  }
  case "test-lock": {
    // PL-16: only the test-owner's edit unlocks; anyone may lock again. Every
    // session's unlock and request of the file goes.
    if (!a) fail("usage: test-lock <file>");
    const rel = repoPath(a);
    const left = readStateList(root, "unlocks.json").filter((u) => u?.file !== rel);
    writeStateList(root, "unlocks.json", left);
    writeStateList(root, "unlock-requests.json", readStateList(root, "unlock-requests.json").filter((r) => r?.file !== rel));
    out({ locked: rel, unlocked: left.map((u) => u.file) });
    break;
  }
  case "unlock-request": {
    // Why a locked test must change: what lets the test-owner edit it, and
    // what the summary page shows. A request by itself unlocks nothing.
    const state = readState(root);
    if (!state || !["implementation", "validation"].includes(state.stage) || !state.testLock)
      fail(`unlock-request: no test lock at this stage (${state?.stage ?? "no active item"}) — tests are locked only in implementation and validation`);
    const session = currentSession();
    if (!session) fail("unlock-request: no session id (CLAUDE_CODE_SESSION_ID) — the unlock would bind to no session");
    if (!a) fail('usage: unlock-request <file> "<reason>"');
    const rel = repoPath(a);
    if (!(state.testLock.files ?? []).includes(rel)) fail(`unlock-request: "${rel}" is not locked — edit it directly`);
    // One line, no control characters, capped: the text lands on the summary
    // page.
    const reason = String(b ?? "")
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .trim()
      .slice(0, 500);
    if (!reason) fail(`usage: unlock-request <file> "<reason>" — the reason is what the user reads on the summary page`);
    const others = readStateList(root, "unlock-requests.json").filter((r) => !(r?.file === rel && r?.session === session));
    const entry = { file: rel, reason, session, at: new Date().toISOString() };
    writeStateList(root, "unlock-requests.json", [...others, entry]);
    out(entry);
    break;
  }
  case "pref-get": {
    out({ [a]: readPrefs(root)[a] ?? null });
    break;
  }
  case "pref-set": {
    // Typos must not become silent no-ops: an unvalidated testScope mirrors
    // garbage onto the item and the validator resolves it as an unknown scope.
    // AC-33: `none` ended in a manual checklist, and the run no longer stops
    // for one. A `none` already stored counts as `specific`.
    if (a === "testScope" && b === "none")
      fail("testScope 'none' was removed: the gate always runs the tests — use 'specific' or 'all'");
    if (a === "testScope" && !["all", "specific"].includes(b)) fail("testScope must be 'all' or 'specific'");
    if (!["testScope"].includes(a)) fail(`unknown pref '${a}' (known: testScope)`);
    const prefs = readPrefs(root);
    prefs[a] = b;
    writePrefs(root, prefs);
    // Mirror onto the active item so hooks/validator see the resolved scope.
    const state = readState(root);
    if (state && a === "testScope") {
      state.testScope = b;
      save(state);
    }
    out({ [a]: b });
    break;
  }
  case "finish": {
    const state = readState(root);
    if (!state) fail("no active item");
    await refuseIfFrozen(state);
    // The item does not end in the transcript, it ends in something the user
    // can open, skim and come back to a week later. Checked before the stage
    // flips: archiving first would leave no active item to fix it against.
    // The two escapes are read in any position (pipeline-writes-okf AC-18),
    // each with a value that is present, not empty and not a flag.
    const summaryWaived = flagValue("--no-summary");
    const okfWaived = flagValue("--no-okf");
    // defect-origin-trace AC-5: a fix or hotfix started with the mark owes a valid `## Origin`;
    // neither escape skips it. An old item (no mark), a feature and a retire pass as before.
    if (state.origin === 1 && (state.type === "fix" || state.type === "hotfix")) {
      const heading = `## ${L("heading.origin")}`;
      const doc = readDoc(state);
      if (doc === null) fail(`${heading}: doc not found (${state.artifacts?.doc ?? "no path in the state"})`);
      const { originProblems, originContext, parseOrigin } = await import("./origin.mjs");
      const ctx = originContext({ cwd: root });
      for (const w of ctx.warnings) process.stderr.write(`wf: warning: ${w}\n`);
      const entries = parseOrigin(doc).entries;
      // A problem names its line; the slug it is about is quoted so the refusal can be acted on.
      const problems = originProblems(doc, { ...ctx, selfSlug: state.slug }).map((p) => {
        const e = entries.find((x) => p.startsWith(`line ${x.line}: slug without a doc`));
        return e ? `${p} (${e.origins.join(", ")})` : p;
      });
      if (problems.length) {
        const shown = problems.slice(0, 3).join("; ") + (problems.length > 3 ? ` (+${problems.length - 3})` : "");
        fail(`${heading} invalid in ${state.artifacts?.doc ?? "the item doc"}: ${shown}. Write it with: ${gcli("origin")} write <doc> --entry "<line>"`);
      }
    }
    if (!summaryWaived && !pageUrl(state, readDoc(state), "summary")) {
      fail(
        `the docs stage ends with a published summary: ${pageMissing("summary")} ` +
          `(facts: ${gcli("summary-facts")}). To finish without one: finish --no-summary "<reason>"`
      );
    }
    // The page is rendered from the doc: a link to a page whose doc has no
    // prose is a link to a hollow page (summary-published-decision AC-19).
    const hollow = summaryWaived ? [] : missingProse(readDoc(state));
    if (hollow.length) {
      fail(
        `the summary page is rendered from ${state.artifacts?.doc ?? "the item doc"}, which lacks: ` +
          `${hollow.join(", ")}. Write them, re-render (${gcli("summary-page")}) and ` +
          'republish to the same link. To finish without a page: finish --no-summary "<reason>"'
      );
    }
    // retire-lane AC-21: the nominations of an item that carries them, format only.
    if (state.nominations) {
      const { nominationProblems } = await import("./retire.mjs");
      const bad = nominationProblems(readDoc(state) ?? "");
      if (bad.length)
        fail(
          `## ${L("heading.retireCandidates")} in ${state.artifacts?.doc ?? "the item doc"}: ${bad.join("; ")}. ` +
            `Write \`- _(${L("placeholder.none")})_\` or one line per test: - \`<file>\` › \`<title>\` — <reason>`
        );
    }
    // pipeline-examples-autonomy AC-39: a round cap reached and a weakened
    // test are explained on the page, each in its own section. What applies is
    // a fact summary-facts computes — its `missing` is the single source.
    if (!summaryWaived && !isLegacy(state)) {
      const { collectFacts } = await import("./summary-facts.mjs");
      const empty = (collectFacts({ cwd: root }).missing ?? []).filter((m) =>
        [`## ${L("heading.capWarnings")}`, `## ${L("heading.weakenedTests")}`].some((s) => m.includes(s))
      );
      if (empty.length)
        fail(
          `the summary page must explain what this run left open — in ${state.artifacts?.doc ?? "the item doc"}: ` +
            `${empty.join("; ")}. Write it (ids and paths, never test or log excerpts), re-render and republish to the same link`
        );
    }
    // pipeline-writes-okf AC-17 / AC-18: last, the full OKF state — what the
    // gate, structure only, left to this point (indexes, stamp, description).
    // `--no-okf` skips it on the record, except personal data — and a
    // validator that did not run, which checked no personal data either.
    const okfProblems = await okfFinishProblems(okfWaived);
    if (okfProblems.length) {
      const shown = okfProblems.slice(0, 3).map((p) => `  - ${p}`);
      if (okfProblems.length > 3) shown.push(`  (+${okfProblems.length - 3})`);
      const dead = Boolean(okfWaived) && okfProblems.some(okfValidatorDead);
      const scope = !okfWaived
        ? ""
        : dead
          ? " — the validator did not run, so nothing checked the bundle for personal data, which --no-okf never covers"
          : " of personal data, which --no-okf never covers";
      fail(
        `invalid OKF bundle — ${okfProblems.length} problem(s)${scope}:\n` +
          `${shown.join("\n")}\n` +
          (dead
            ? `Make the validator run — ${gcli("okf-check")} says why (an unreadable file, an unreadable ` +
              `docs/.okf-pii-allow.json, docs/ not a plain directory) —, then ${STAMP_CMD}, commit and finish again`
            : okfWaived
              ? "Remove or anonymize the data (" + okfMigrateCli() + " --anonymize), or list the doc with its count in docs/.okf-pii-allow.json; then " +
                `${STAMP_CMD}, commit and finish again`
              : `Regenerate and stamp: ${STAMP_CMD}; fix what the validator lists (${gcli("okf-check")}), write the descriptions, ` +
                'commit and finish again. For a bundle this item did not break: finish --no-okf "<reason>" (never covers pii-suspect)')
      );
    }
    if (summaryWaived) state.summaryWaived = summaryWaived;
    if (okfWaived) state.okfWaived = okfWaived;
    state.stage = "done";
    // Persist BEFORE archiving: archiveState renames current.json into the
    // archive, so an unsaved stage change would be lost and a failed rename
    // would leave a non-done item gating stops forever. Closing the item is
    // an act of ownership: the archive names the conversation that closed it
    // (the merge question that follows reads it — treeItemOn).
    save(adopt(state));
    await logStageEvent(state, "finish", "done");
    archiveState(root, state);
    removeFactsFiles();
    out({ finished: state.item, archived: true, summaryWaived: summaryWaived ?? null, okfWaived: okfWaived ?? null });
    break;
  }
  case "abandon": {
    const state = readState(root);
    if (!state) fail("no active item");
    state.abandoned = true;
    state.abandonedAtStage = state.stage;
    save(adopt(state));
    archiveState(root, state);
    removeFactsFiles();
    out({ abandoned: state.item, atStage: state.abandonedAtStage, archived: true });
    break;
  }
  case "cascade": {
    // cascade AC-6 / AC-7: the cheap-model-first cascade. The wf measures the proof itself
    // (runs the test, reads the recorded witness verdict) and
    // records the route; the record is informative, only `accept` takes an item off the Opus.
    const C = await import("./cascade.mjs");
    const state = readState(root);
    if (!state) fail("no active item");
    const ID_RE = /^[A-Za-z][A-Za-z0-9-]{0,31}$/;
    const sub = a;
    // The item this command started on is still the active one (as `round premutate` checks).
    const stillActive = () => {
      const fresh = readState(root);
      return fresh &&
        fresh.item === state.item &&
        fresh.created === state.created &&
        (fresh.startToken ?? null) === (state.startToken ?? null)
        ? fresh
        : null;
    };
    const { withLockSync } = await import("./heavy-slot.mjs");
    const record = (field, key, value, beforeSave = null) => {
      // Only the write is under the mutex (re-read, stillActive, beforeSave, alter, save): the
      // measuring above stays outside, so parallel calls neither lose a key nor queue behind it.
      // Abandoned, finished or replaced meanwhile: saving would bring the stale item back to
      // life — nothing is recorded (the route is still printed). `beforeSave` is another write
      // of the same decision: it runs only on the item this check found still active, before
      // the record is saved (a throw in it saves nothing, and the lock is released).
      let refusal = null;
      let entered = false;
      const step = () => {
        entered = true;
        const fresh = stillActive();
        if (!fresh) {
          process.stderr.write(`wf: item '${state.item}' is no longer active — the cascade record was not saved\n`);
          return false;
        }
        try {
          beforeSave?.();
        } catch (e) {
          // A refusal ends the process on the spot (fail → process.exit): hand it out after the
          // lock is released, never from inside the step.
          refusal = e;
          return false;
        }
        fresh.cascade = fresh.cascade && typeof fresh.cascade === "object" ? fresh.cascade : {};
        fresh.cascade[field] = fresh.cascade[field] && typeof fresh.cascade[field] === "object" ? fresh.cascade[field] : {};
        fresh.cascade[field][key] = value;
        save(adopt(fresh));
        return true;
      };
      let saved;
      try {
        saved = withLockSync(join(stateDir(root), "cascade.lock"), step);
      } catch (e) {
        // A state directory that cannot be written has no mutex to take (and the save below would
        // fail the same way): the step runs as it always did.
        if (entered || !["EACCES", "EPERM", "EROFS"].includes(e?.code)) throw e;
        saved = step();
      }
      if (refusal) fail(refusal.message);
      return saved;
    };
    const valueOf = (name) => {
      const i = args.indexOf(name);
      return i === -1 ? null : (args[i + 1] ?? null);
    };
    const round = state.gate?.round ?? 0;
    if (sub === "refute") {
      const id = b;
      const answer = c;
      if (state.stage !== "validation") fail(`cascade refute only runs at stage 'validation' (item is at '${state.stage}')`);
      if (!ID_RE.test(id ?? "")) fail("usage: cascade refute <id> <answer> [--test <file> --name <title>] [--mutant <path:line>] — id must match ^[A-Za-z][A-Za-z0-9-]{0,31}$");
      const mutant = valueOf("--mutant");
      const kind = mutant ? "mutant" : "finding";
      try {
        C.refuteRoute({ kind, answer, proof: "none" });
      } catch (e) {
        fail(`cascade refute: ${e.message}`);
      }
      let first;
      try {
        first = C.refuteFirst({ lane: state.type, round });
      } catch (e) {
        fail(`cascade refute: ${e.message}`);
      }
      if (first !== "sonnet") fail(`cascade refute: the first refutation of ${state.type} round ${round} is the Opus's — no Sonnet attempt to measure`);
      const testFile = valueOf("--test");
      const title = valueOf("--name");
      let proof = "none";
      let notes = [];
      if (testFile !== null) {
        if (!title) fail("cascade refute: --test needs --name <title>");
        const abs = resolve(root, testFile);
        const rel = relative(root, abs);
        // Lexical check only (no realpath): a file strictly inside the tree.
        const inside = rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
        let isFile = false;
        try {
          isFile = inside && statSync(abs).isFile();
        } catch {
          isFile = false;
        }
        if (!isFile) fail(`cascade refute: test file ${testFile} not found inside the tree`);
        const relPosix = rel.split(sep).join("/");
        const { runItemTests, classifyFailure, resultsNamed, QueueExit } = await import("./red-check.mjs");
        let results = [];
        let queued = false;
        try {
          results = runItemTests(root, [relPosix]);
        } catch (e) {
          if (!(e instanceof QueueExit)) throw e;
          // The tests did not run (heavy queue): nothing is measured, the lines reach stderr.
          queued = true;
          process.stderr.write(`${e.message}\n`);
        }
        // The named test only, under any runner (resultsNamed): its full name as reported, or its
        // own title with or without its describe titles — never a longer title that ends with it.
        // No match, or more than one, measures nothing (proof none).
        const named = resultsNamed(results, title);
        const [only] = named.length === 1 ? named : [];
        // A file that does not load: a failed result named after the file itself and none
        // matching --name — the proof is wrong-reason.
        const loadFailed =
          named.length === 0 && results.some((r) => r.status === "failed" && (r.name === relPosix || r.name === rel || r.name === abs));
        if (only?.status === "failed") proof = classifyFailure(only.message) === "right" ? "red" : "wrong-reason";
        else if (only?.status === "passed") proof = "passed";
        else if (loadFailed) proof = "wrong-reason";
        // No mutant hunt exists: a passing test proves nothing.
        if (proof === "passed") proof = "none";
      }
      let route;
      try {
        route = C.refuteRoute({ kind, answer, proof }) === "accept" ? "sonnet" : "opus";
      } catch (e) {
        fail(`cascade refute: ${e.message}`);
      }
      record("refute", `${round}/${id}`, route);
      line(notes.length ? { route, proof, notes } : { route, proof });
      break;
    }
    if (sub === "witness") {
      const pid = b;
      const answer = c;
      if (state.type !== "retire" || state.stage !== "tests") fail(`cascade witness only runs at stage 'tests' of the retire lane (item is ${state.type} at '${state.stage}')`);
      if (!/^P-[1-9]\d*$/.test(pid ?? "")) fail("usage: cascade witness <P-n> <found|none|missing>");
      try {
        C.refuteRoute({ kind: "witness", answer, proof: "none" });
      } catch (e) {
        fail(`cascade witness: ${e.message}`);
      }
      let verdict = null;
      try {
        const ev = JSON.parse(readFileSync(join(stateDir(root), "retire-evidence.json"), "utf8"));
        // Only the evidence of this very item: the slug is a string equal (case included) to state.slug.
        const mine = typeof ev?.slug === "string" && ev.slug === state.slug;
        const v = mine && ev?.verdicts && Object.hasOwn(ev.verdicts, pid) ? ev.verdicts[pid]?.verdict : null;
        verdict = typeof v === "string" ? v : null;
      } catch {
        verdict = null;
      }
      const proof = verdict === null ? "none" : verdict === "witness" ? "confirmed" : "rejected";
      const route = C.refuteRoute({ kind: "witness", answer, proof }) === "accept" ? "sonnet" : "opus";
      // Routed to the Opus: the verdict recorded for the Sonnet's attempt no longer settles the
      // candidate — `retire.mjs check` owes the witness again until a new verdict is recorded.
      // No verdict yet with a patch or `none` answered: routed before that attempt was judged, so
      // the next verdict is the Sonnet's and is owed too (escalateWitness marks it ahead). Not on
      // `missing` with no verdict: there is no attempt to judge, the next verdict is the Opus's own.
      // The mark and the record are one decision: both follow the record's re-read of the state,
      // so an item abandoned or replaced since the start gets neither (never the mark alone).
      const owed = route === "opus" && (verdict !== null || answer !== "missing");
      const { escalateWitness } = owed ? await import("./retire.mjs") : {};
      record("witness", pid, route, () => {
        if (!escalateWitness) return;
        try {
          escalateWitness(root, state.slug, pid);
        } catch (e) {
          throw new Error(`cascade witness: could not mark the verdict of ${pid} as owed to the Opus: ${e.message}`);
        }
      });
      line({ route, proof });
      break;
    }
    if (sub === "fix") {
      const id = b;
      if (!["feature", "fix"].includes(state.type)) fail(`cascade fix only runs in the feature and fix lanes (item is ${state.type})`);
      if (state.stage !== "validation") fail(`cascade fix only runs at stage 'validation' (item is at '${state.stage}')`);
      if (!ID_RE.test(id ?? "")) fail("usage: cascade fix <id> <survivor|C|A|B|G> <untried|passed|failed>");
      const tried = args[4];
      let route;
      try {
        route = C.fixRoute({ kind: c, round, sonnet: tried });
      } catch (e) {
        fail(`cascade fix: ${e.message}`);
      }
      if (["survivor", "C"].includes(c) && ["passed", "failed"].includes(tried) && route !== "none") {
        record("fix", `${round}/${id}`, tried === "passed" ? "sonnet" : "opus");
      }
      line({ route });
      break;
    }
    fail("usage: cascade refute <id> <answer> [--test <file> --name <title>] [--mutant <path:line>] | cascade witness <P-n> <found|none|missing> | cascade fix <id> <survivor|C|A|B|G> <untried|passed|failed>");
    break;
  }
  default:
    // The list of commands starts the output (retire-lane-llm-speedup AC-10.j): no `wf:` prefix.
    failBare(
      "commands: start <slug> <feature|fix> | start <slug> hotfix <incident|small> | mainline-question <slug> | screens [<file.html>] (specs only) | spec-question [--no-interview \"<reason>\"] | plan-question [--no-interview \"<reason>\"] | questions | merge-question [<branch>] | stage <name> [--no-interface|--no-red-check|--force-lane|--no-design-system|--no-preflight|--survivors|--rewind \"<reason>\"] | design-system <use <version>|import <dir> <version>> | await <question> (specs only) | bail \"<reason>\" | defer --at <HH:MM | \"YYYY-MM-DD HH:MM\" | now> | defer --cancel | get | resume [--slices [--recipient <name>]] | protocol [<id>] | round <start|get|premutate|retry> [--survivors \"<reason>\"] | sync | cascade refute <id> <answer> [--test <file> --name <title>] [--mutant <path:line>] | cascade witness <P-n> <found|none|missing> | cascade fix <id> <survivor|C|A|B|G> <untried|passed|failed> | tier | model <role> <id> [--effort <e>] | lots <implementer|test-writer> <plan.json> | unlock-request <file> \"<why>\" | test-lock <file> | pref-get <k> | pref-set <k> <v> | finish [--no-summary \"<reason>\"] [--no-okf \"<reason>\"] | abandon — start, stage, model, mode and await take --full"
    );
}

// Every command that gets here succeeded: end once its reply reached the
// reader — `get` prints the whole state — and without a stack when the reader
// stopped early (`wf.mjs get | head`).
exitAfterFlush(0);

// bash-output-filter:recipient
