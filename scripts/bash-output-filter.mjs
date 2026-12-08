#!/usr/bin/env node
// bash-output-filter — PreToolUse(Bash) hook, feature
// token-cut-stage-session-slices-effort (AC-10, AC-11, R-4, R-6, R-7).
//
// `bashOutputRewrite(command, input)` decides whether a Bash command is
// rewritten and how. Each rewrite is a *kind*: `{ rewrite: true, kind, command }`
// or `{ rewrite: false }`. The kinds live in KINDS, tried in order, first to
// answer wins — later runs add `step` and `recipient` ahead of `cap`.
//
// Kind `test`: a command `testOutputRewrite` takes becomes its rewritten
// command (`test-output.mjs run --b64 …`) when `<cwd>/.claude/hooks/test-output.mjs`
// exists; without it the command is kept.
//
// Kind `cap` (bash-output-filter:cap): the output of any other command is cut
// to 8000 characters by `test-output.mjs cap` (head, a note, tail; the whole
// masked output goes to a 0600 log). The command becomes
//   <prefix>{ ( <body>⏎); printf '\n@@bash-cap-exit:%d\n' "$?"; } 2>&1 | node .claude/hooks/test-output.mjs cap
// where `<prefix>` is a leading `cd <dir> && ` (kept outside the block so the
// working directory keeps holding for the next calls) and `<body>` the rest,
// intact. Not cut: scripts of `.claude/hooks/`, `scripts/e2e/run.mjs`, a
// command `testOutputRewrite` takes, `FULL_OUTPUT=1`, background runs, any
// `cd`/`pushd`/`popd` outside that single leading `cd`, unbalanced quotes, a
// trailing `\`, an empty or over-64-KiB command, and a tree whose
// `test-output.mjs` lacks the cap marker.
//
// As a script it reads the hook payload on stdin and prints at most one
// `hookSpecificOutput.updatedInput` (the other tool_input fields kept); it
// never decides permission and always exits 0. It is the plugin's only Bash
// rewriter (Claude Code applies one updatedInput per call), so it also applies
// late-start.mjs: in a session where SessionStart did not put `gated` on PATH,
// each `gated` becomes the plugin's own cli/gated, with a one-time warning.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { segments } from "./guard-heavy.mjs";
import { isPipelineStep, testOutputRewrite } from "./test-output.mjs";
import { findRoot } from "./state.mjs";
import { VENDORED, engineCommand, namesScript, scriptPath, SCRIPTS } from "./plugin-root.mjs";
import { clearSent } from "./protocol-sent.mjs";
import { lateStart, rewriteGated } from "./late-start.mjs";

const MAX_COMMAND_BYTES = 64 * 1024;
const CAP_MARKER = "bash-output-filter:cap";
const FULL_OUTPUT_IN_COMMAND = /(?:^|[\s;&|(])FULL_OUTPUT=["']?1["']?(?=$|[\s;&|)])/;
const LEADING_CD = /^(cd ([^\s$~'"`\\;&|<>()*?]+) && )/;
const ASSIGN_WORD = /^[A-Za-z_][A-Za-z0-9_]*=/;
const CD_WORDS = new Set(["cd", "pushd", "popd"]);
// Keywords and prefixes a `cd` can hide behind (`if cd x`, `time cd x`).
const CMD_PREFIX = new Set(["if", "then", "elif", "else", "do", "while", "until", "time", "command", "builtin", "!", "{", "("]);
const INTERPRETERS = new Set(["node", "bash", "sh", "zsh", "dash"]);
const HOOK_SCRIPT = /(?:^|\/)\.claude\/hooks\/[^/\s]+$/;
// A script of this engine, wherever it is installed (the plugin cache).
const ownScript = (w) => w.startsWith(SCRIPTS + "/");
const GATED = /(?:^|\/)gated$/;
const E2E_SCRIPT = /(?:^|\/)scripts\/e2e\/run\.mjs$/;

// Quote-aware scan: an unterminated quote, a trailing `\`, a background `&`
// (`&&`, `>&`, `<&`, `&>` and `|&` are not one).
function scan(command) {
  let quote = null;
  let background = false;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (c === "\\") i++;
      else if (c === '"') quote = null;
      continue;
    }
    if (c === "\\") {
      if (i + 1 >= command.length) return { open: true, background };
      i++;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      continue;
    }
    if (c === "&") {
      if (command[i + 1] === "&") i++;
      else if (!(command[i - 1] === ">" || command[i - 1] === "<" || command[i - 1] === "|" || command[i + 1] === ">")) background = true;
    }
  }
  return { open: quote !== null, background };
}

const unquote = (w) => w.replace(/^["']|["']$/g, "");

// The words of one segment after assignments and grouping noise.
function commandWords(segment) {
  const w = segment.split(/\s+/).filter(Boolean).map(unquote);
  while (w.length && (/^[{(!]+$/.test(w[0]) || ASSIGN_WORD.test(w[0]))) w.shift();
  if (w.length) w[0] = w[0].replace(/^[{(]+/, "");
  return w;
}

// True when the segment runs a script of `.claude/hooks/` or the e2e runner.
function runsProtectedScript(w) {
  const [cmd, ...args] = w;
  if (!cmd) return false;
  if (HOOK_SCRIPT.test(cmd) || E2E_SCRIPT.test(cmd) || ownScript(cmd) || GATED.test(cmd)) return true;
  if (!INTERPRETERS.has(cmd)) return false;
  const script = args.find((a) => !a.startsWith("-"));
  return !!script && (HOOK_SCRIPT.test(script) || E2E_SCRIPT.test(script) || ownScript(script));
}

function hasMarker(dir, marker = CAP_MARKER, script = "test-output.mjs") {
  try {
    // A vendored copy is the tree's own; the plugin's scripts are this engine.
    const file = VENDORED ? resolve(dir, ".claude", "hooks", script) : scriptPath(script);
    return existsSync(file) && readFileSync(file, "utf8").includes(marker);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- kind: cap

export const wrapCap = (body) => `{ ( ${body}\n); printf '\\n@@bash-cap-exit:%d\\n' "$?"; } 2>&1 | ${engineCommand("test-output")} cap`;

// True when the resolved directory is, or lies under, `.claude/worktrees/<name>`:
// consecutive segments `.claude`, `worktrees` and a non-empty name (no realpath,
// never a text prefix). In a worktree the isolation guard refuses piped Bash.
function inWorktree(dir) {
  const parts = resolve(dir).split("/").filter(Boolean);
  for (let i = 0; i + 2 < parts.length; i++) {
    if (parts[i] === ".claude" && parts[i + 1] === "worktrees") return true;
  }
  return false;
}

function capRewrite(command, ctx) {
  if (ctx.background || ctx.scan.open || ctx.scan.background) return null;
  let prefix = "";
  let body = command;
  let treeDir = ctx.cwd;
  const lead = LEADING_CD.exec(command);
  if (lead) {
    const dir = resolve(ctx.cwd, lead[2]);
    if (findRoot(dir) !== dir) return null;
    prefix = lead[1];
    body = command.slice(prefix.length);
    treeDir = dir;
  }
  if (inWorktree(treeDir)) return null;
  if (body.trim() === "") return null;
  for (const seg of segments(body)) {
    const w = commandWords(seg);
    if (CD_WORDS.has(w.find((x) => !CMD_PREFIX.has(x)))) return null;
    if (runsProtectedScript(w)) return null;
  }
  if (!hasMarker(treeDir)) return null;
  return { rewrite: true, kind: "cap", command: prefix + wrapCap(body) };
}

// --------------------------------------------------------------- kind: step

const STEP_MARKER = "bash-output-filter:step";
const STEP_COMMAND = /^TEST_TAG=([A-Za-z0-9_.:@%+=-]+) (\S.*)$/;
const STEP_PREFIX = `${engineCommand("test-output")} step --b64 `;

// `TEST_TAG=<tag> <heavy pipeline step>` → `test-output.mjs step --b64 <b64>`
// (bash-output-filter:step). The step is what `isPipelineStep` says, the same
// predicate the `step` subcommand applies; background is fine — the agent
// waits with `wait --tag`. `prefix` carries the tag into the environment.
function stepRewrite(command, ctx) {
  const m = STEP_COMMAND.exec(command);
  if (!m || !isPipelineStep(m[2])) return null;
  if (!hasMarker(ctx.cwd, STEP_MARKER)) return null;
  return { rewrite: true, kind: "step", prefix: `TEST_TAG=${m[1]} `, command: STEP_PREFIX + Buffer.from(m[2], "utf8").toString("base64") };
}

// ----------------------------------------------------------- kind: recipient

const RECIPIENT_MARKER = "bash-output-filter:recipient";
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
// `gated wf …` (the plugin) or `node .claude/hooks/wf.mjs …` (a vendored copy).
const WF_COMMAND = /^(gated wf|node \.claude\/hooks\/wf\.mjs)(?: (\S.*))?$/;
const COMPOUND = /[|<>;&`\n]|\$\(/;

// `agent-<agent_id>` when the event carries an agent, else `main-<session_id>`;
// an id outside ^[A-Za-z0-9_-]{1,128}$ gives no key.
export function recipientKey(input) {
  const agent = input?.agent_id;
  if (agent !== undefined && agent !== null) return typeof agent === "string" && ID_RE.test(agent) ? `agent-${agent}` : null;
  const session = input?.session_id;
  return typeof session === "string" && ID_RE.test(session) ? `main-${session}` : null;
}

// A plain `wf.mjs …` command gets `--recipient <key>` right after `wf.mjs`
// (bash-output-filter:recipient), so the reply can skip what the caller holds.
function recipientRewrite(command, ctx) {
  if (ctx.background || ctx.scan.open || ctx.scan.background) return null;
  let prefix = "";
  let body = command;
  let treeDir = ctx.cwd;
  const lead = LEADING_CD.exec(command);
  if (lead) {
    const dir = resolve(ctx.cwd, lead[2]);
    if (findRoot(dir) !== dir) return null;
    prefix = lead[1];
    body = command.slice(prefix.length);
    treeDir = dir;
  }
  if (COMPOUND.test(body)) return null;
  const m = WF_COMMAND.exec(body);
  if (!m) return null;
  if (/(?:^|\s)--recipient(?:[\s=]|$)/.test(m[2] ?? "")) return null;
  const key = recipientKey(ctx.input);
  if (!key) return null;
  if (!hasMarker(treeDir, RECIPIENT_MARKER, "wf.mjs")) return null;
  return { rewrite: true, kind: "recipient", command: `${prefix}${m[1]} --recipient ${key}${m[2] ? ` ${m[2]}` : ""}` };
}

// Tried in order; the first kind that answers wins.
const KINDS = [stepRewrite, recipientRewrite, capRewrite];

// ------------------------------------------------------------------ verdict

export function bashOutputRewrite(command, input = {}) {
  const none = { rewrite: false };
  try {
    if (typeof command !== "string" || command.trim() === "") return none;
    if (Buffer.byteLength(command, "utf8") > MAX_COMMAND_BYTES) return none;
    if (process.env.FULL_OUTPUT === "1" || FULL_OUTPUT_IN_COMMAND.test(command)) return none;
    const cwd = typeof input?.cwd === "string" && input.cwd ? input.cwd : process.cwd();
    // Kind `test`: a pure test command goes through `test-output.mjs run`, but
    // only when the cwd holds the wrapper (else the command is kept).
    const test = testOutputRewrite(command, process.env);
    if (test.rewrite) {
      return existsSync(VENDORED ? resolve(cwd, ".claude", "hooks", "test-output.mjs") : scriptPath("test-output")) ? { rewrite: true, kind: "test", command: test.command } : none;
    }
    const ctx = {
      input,
      cwd,
      background: input?.tool_input?.run_in_background === true,
      scan: scan(command),
    };
    for (const kind of KINDS) {
      const verdict = kind(command, ctx);
      if (verdict) return verdict;
    }
  } catch {
    /* the hook never blocks a command */
  }
  return none;
}

function main() {
  let input;
  try {
    input = JSON.parse(readFileSync(0, "utf8"));
  } catch {
    return;
  }
  if (!input || typeof input !== "object") return;
  // PreCompact / SessionStart: this context forgets what it was sent (AC-16).
  if (input.hook_event_name === "PreCompact" || input.hook_event_name === "SessionStart") {
    const key = recipientKey(input);
    if (key) clearSent(findRoot(typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd()), key);
    return;
  }
  if (input.tool_name !== "Bash") return;
  if (input.hook_event_name !== undefined && input.hook_event_name !== "PreToolUse") return;
  const toolInput = input.tool_input;
  if (!toolInput || typeof toolInput !== "object" || Array.isArray(toolInput)) return;
  const verdict = bashOutputRewrite(toolInput.command, input);
  // A session whose SessionStart did not put `gated` on PATH (late-start.mjs).
  let late = null;
  try {
    late = lateStart(input);
  } catch {
    /* the hook never blocks a command */
  }
  const original = typeof toolInput.command === "string" ? toolInput.command : "";
  let command = verdict.rewrite ? (verdict.prefix ?? "") + verdict.command : original;
  if (late) command = rewriteGated(command);
  if (command === original && !late?.warn) return;
  const hso = { hookEventName: "PreToolUse" };
  if (command !== original) hso.updatedInput = { ...toolInput, command };
  if (late?.warn) hso.additionalContext = late.warn.model;
  const out = { ...(late?.warn ? { systemMessage: late.warn.user } : {}), hookSpecificOutput: hso };
  process.stdout.write(JSON.stringify(out) + "\n");
}

import { runAsMain } from './run-as-main.mjs';
const mainArgv1 = process.argv[1];
const mainUrl = import.meta.url;
if (runAsMain(mainArgv1, mainUrl)) {
  try {
    main();
  } catch {
    /* the hook never blocks a command */
  }
}
