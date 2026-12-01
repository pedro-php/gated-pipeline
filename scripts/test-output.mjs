#!/usr/bin/env node
// test-output — feature agent-split-token-cut (AC-2, AC-3, AC-5, R-1, R-2).
//
//   node .claude/hooks/test-output.mjs run --b64 <base64 of a test command>
//     Runs the command with `bash -c` in the cwd. The whole output (stdout and
//     stderr, secrets masked as in the FACTS) goes to a 0600 log under
//     `.claude/state/out/test-output/` of the worktree that holds the cwd; stdout
//     gets only the filtered output (failure lines, capped at 200, then the
//     runner summary — or, when no failure line is recognised and the exit is
//     not 0, the last 60 lines before the summary) and a last line
//     `test-output: log <path>`. Exits with the command's exit code (128 + n
//     for a signal). Each run leaves `<iso>-<pid>.log`, a `.run` sidecar (tag,
//     pid start) while it runs and a `.exit` `{ exit, tag, pid, started, ended }`
//     once it ends; the 20 newest logs are kept. A payload that is not a pure
//     test command (the same predicate as the PreToolUse rewrite) is refused:
//     the allow rule on this script never opens a door to an arbitrary command.
//
//   node .claude/hooks/test-output.mjs wait [--tag <tag>] [--max <seconds>]
//     Blocks until the newest run of the worktree (with `--tag`, the newest
//     that carried `TEST_TAG=<tag>`) ends, then prints its filtered output and
//     exits with its exit. `--max`: default 170, capped at 175 (under the hook limit of 178 s). Out of time →
//     `test-output: ainda rodando — <log>`, exit 124; wrapper dead without a
//     `.exit` → exit 125; no run → exit 2.
//     Which run, exactly:
//     - A run is handed out once: the run a `wait` reported (its exit, or 125)
//       gets a `.waited` sidecar, and a later `wait` of the selection takes
//       only a newer run — none within WAIT_GRACE_S → exit 2, `nenhuma
//       execução nova`. No run at all within the grace → exit 2, `nenhuma
//       execução`.
//     - A run still running is taken at once. A run that already ended (or
//       died) and was never handed out is taken only when no newer run of the
//       selection registers within WAIT_GRACE_S: a launch issued in the same
//       breath as the `wait` wins over it.
//     - A run whose output went straight to its caller (a foreground run) is
//       never marked as handed out: `run` cannot tell foreground from
//       background (Claude Code gives both the same output file). So a reused
//       tag whose new launch never reached this wrapper (a `|`, a
//       redirection, `FULL_OUTPUT=1`) gets the older run's result after the
//       grace. The agent texts use a new tag for every launch: a launch that
//       bypassed the wrapper then leaves its tag with no run, exit 2.
//     - Without `--tag` the wrapper cannot tell whose run is whose: it refuses
//       (exit 2, naming `wait --tag`) while a run other than the newest was
//       never handed out and either of the two still runs. Once all have
//       ended it hands out the newest, whoever launched it.
//
//   node .claude/hooks/test-output.mjs wait-agent <file> [--max <seconds>]
//     Read-only (creates and changes nothing). Waits, within the budget of
//     `wait` (default 170, cap 175, `--max` only a positive integer in digits),
//     for the transcript <file> of a worker to end: the last complete
//     `assistant`/`user` line (attachment and other lines never count here) is a
//     `user` with `toolEndsTurn: true`, or an `assistant` with `stop_reason`
//     end_turn or stop_sequence whose content is not only thinking blocks. The
//     first is final at once. The second counts only once the file stayed unchanged for
//     WAIT_SETTLE_S on the wait clock: a text-only message may be a draft, and
//     the worker goes on right after it (a reminder line, tool calls, a
//     SubagentHandback). A settle still open at the deadline may finish past it,
//     up to deadline + WAIT_SETTLE_S, so a file that keeps growing cannot extend
//     the wait: at most 177 s, under the hook limit of 178 s. Then prints the
//     report (the message of the last SubagentHandback, else the text of the
//     final message) whole and exits 0; with none, `test-output: worker terminou
//     sem relatório — <file>`. Out of time → one line `test-output: worker ainda
//     rodando — idle <n> min — <file>`, exit 124 (idle: whole minutes since the
//     file's mtime on the real clock, never negative). A worker that stopped
//     without a report → one line `test-output: worker parado — <motivo> — <file>`,
//     exit 3: `interrompido` (last line a user text block that is exactly `[Request
//     interrupted by user]` or `… for tool use]`), `erro da API` (last line an
//     assistant of model `<synthetic>`), `sem fim no transcript` (`finished: true`
//     in the .meta.json beside the file <file> resolves to — the Agent tool hands
//     out a symlink, `tasks/<id>.output` — and the file unchanged for
//     WAIT_STOPPED_GRACE_S = 600 on the real clock). An end_turn with no handback
//     while a task the worker launched has no notice yet is a pause: the wait goes
//     on, 124 whatever `finished` says, as the harness sets it on a paused worker.
//     A launch: a Bash result whose last line (past stdout above it, and a `Session
//     cwd remains` note below it) starts with the sentence of a background command
//     (`Command running in background with ID: X`, `Command was moved to the
//     background (ID: X)`, `Command did not complete within its Ns timeout and was
//     moved to the background (ID: X)`), or an `Agent` result `Async agent launched
//     successfully` with `agentId: X`. A notice: a `user` line or a `queued_command`
//     attachment of origin task-notification, each `<task-id>` in it clearing that
//     exact id; only its ids are read. A missing, unreadable or vanished file, or a
//     directory → stderr `test-output: worker sem arquivo — <file>`, exit 2.
//
//   node .claude/hooks/test-output.mjs cap        (bash-output-filter:cap)
//     Reads the output of a Bash command wrapped by bash-output-filter.mjs
//     (stdin; its last line `@@bash-cap-exit:<n>` and the `\n` before it are
//     stripped; exit = n, 1 without that line). Up to 8000 characters (code
//     points) pass identical; above it: the head (whole lines up to 3500
//     characters, raw and masked), a one-line note, the tail, both masked; the
//     whole masked output goes, as it arrives, to a 0600 log in the `bash-cap`
//     dir under the state `out` dir (the 20 newest kept; wf.mjs finish/abandon
//     delete it) — memory stays bounded whatever the output's size. TERM →
//     what arrived, cut, plus `(interrupted)`, exit 143.
//
//   node .claude/hooks/test-output.mjs step --b64 <base64 of a pipeline step>   (bash-output-filter:step)
//     Runs a heavy pipeline step (isPipelineStep; anything else → stderr
//     `test-output: step refuses`, exit 2, nothing runs) like `run`: masked 0600
//     log, `.run`/`.exit` sidecars (kind `step`), the TEST_TAG of the
//     environment. Its output is never filtered nor cut: `wait --tag` prints it
//     whole and exits with the step's exit (75 included).
//
// Test seam: TEST_OUTPUT_SECOND_MS (a positive number, default 1000) is the
// length in ms of one second of the `wait` clock — `--max`, its default and
// cap, the grace and the settle — so a test can run the 170/175 s budget in
// seconds.
//
// testOutputRewrite(command, env) is the predicate the PreToolUse hook
// bash-output-filter.mjs applies to every Bash command.
import { spawn } from "node:child_process";
import { closeSync, existsSync, fchmodSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { constants } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { segments } from "./guard-heavy.mjs";
import { exitAfterFlush } from "./exit-after-flush.mjs";
import { engineCommand, namesScript, VENDORED, engineProject } from "./plugin-root.mjs";

const HOOKS_DIR = dirname(fileURLToPath(import.meta.url));
const PREFIX = `${engineCommand("test-output")} run --b64 `;
const MAX_COMMAND_BYTES = 64 * 1024;
const FAILURE_CAP = 200;
const TAIL_LINES = 60;
const KEEP_LOGS = 20;
export const WAIT_DEFAULT_S = 170;
export const WAIT_CAP_S = 175;
const WAIT_GRACE_S = 5;
export const WAIT_SETTLE_S = 2;
export const WAIT_STOPPED_GRACE_S = 600;
const POLL_MS = 250;
const PENDING_FLUSH = 1024 * 1024;

const USAGE = "usage: test-output.mjs run --b64 <base64 command> | step --b64 <base64 step> | wait [--tag <tag>] [--max <seconds>] | wait-agent <file> [--max <seconds>]";

// ------------------------------------------------------------------ predicate

const ASSIGN_WORD = /^[A-Za-z_][A-Za-z0-9_]*=/;
const E2E_TEXT = /playwright|scripts\/e2e\/run\.mjs/;

// A char after which an unquoted `#` starts a word, hence a bash comment
// (`|`, `(`, `)`, `<`, `>` also break words, but are refused on their own).
const WORD_BREAK = /[\s;&]/;

// True when the line holds, outside quotes, a construct the rewrite never
// takes: `|`, `||`, a lone `&`, `$(`, a backtick, a subshell `( … )`; or an
// unterminated quote. Any redirection (`<`, `>`, `>>`, `>|`, `1>`, a heredoc
// `<<`): through the allow rule of this script it would read or write a file
// with no permission prompt, and a heredoc's body lines are not commands nor
// its quotes quotes. Also every construct where bash reads the text in a way
// this parser does not model — a word-start `#` (a comment: quotes inside it
// are not quotes, so they could hide a real command line) and ANSI-C
// quoting `$'…'` (`\'` does not close it) — so the parsed segments are always
// the commands bash runs. Quoting mirrors segments() in guard-heavy.mjs.
function unsafeShell(command) {
  let quote = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (c === "\\") i++;
      else if (c === '"') quote = null;
      else if (c === "`" || (c === "$" && command[i + 1] === "(")) return true;
      continue;
    }
    if (c === "\\") {
      i++;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      continue;
    }
    if (c === "`" || c === "(" || c === ")" || c === "|") return true;
    if (c === "$" && (command[i + 1] === "(" || command[i + 1] === "'")) return true;
    if (c === "#" && (i === 0 || WORD_BREAK.test(command[i - 1]))) return true;
    if (c === "<" || c === ">") return true;
    if (c === "&") {
      if (command[i + 1] !== "&") return true;
      i++;
    }
  }
  return quote !== null;
}

// The words of one segment, quotes removed (`FOO="a b"` → `FOO=a b`).
function words(segment) {
  const out = [];
  let cur = "";
  let has = false;
  let quote = null;
  for (let i = 0; i < segment.length; i++) {
    const c = segment[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === "\\" && quote === '"' && i + 1 < segment.length) cur += segment[++i];
      else cur += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      has = true;
      continue;
    }
    if (c === "\\" && i + 1 < segment.length) {
      cur += segment[++i];
      has = true;
      continue;
    }
    if (/\s/.test(c)) {
      if (has || cur) out.push(cur);
      cur = "";
      has = false;
      continue;
    }
    cur += c;
  }
  if (has || cur) out.push(cur);
  return out;
}

const isE2eDir = (p) => typeof p === "string" && basename(p.replace(/\/+$/, "")) === "e2e";

// The args of `npm`/`npx` without every `--prefix <dir>` / `--prefix=<dir>`,
// wherever it sits (`npm test --prefix e2e` too); `badPrefix` when any of them
// is empty or points at e2e.
function prefixed(args) {
  const rest = [];
  let badPrefix = false;
  for (let i = 0; i < args.length; i++) {
    let dir = null;
    if (args[i] === "--prefix") dir = args[++i] ?? "";
    else if (args[i].startsWith("--prefix=")) dir = args[i].slice("--prefix=".length);
    if (dir === null) rest.push(args[i]);
    else if (!dir || isE2eDir(dir)) badPrefix = true;
  }
  return { badPrefix, rest };
}

// A segment (assignments stripped) that runs a test runner: `npm test*`,
// `npm run test*`, `npx jest|vitest`, `node --test`, `node …/jest.js|vitest.mjs`,
// or `node …/heavy-slot.mjs run -- <one of these>`.
function isRunner(w, inner = false) {
  const [cmd, ...args] = w;
  if (cmd === "npm" || cmd === "npx") {
    const { badPrefix, rest } = prefixed(args);
    if (badPrefix) return false;
    if (cmd === "npx") return rest[0] === "jest" || rest[0] === "vitest";
    return !!rest[0]?.startsWith("test") || (rest[0] === "run" && !!rest[1]?.startsWith("test"));
  }
  if (cmd !== "node") return false;
  let i = 0;
  while (i < args.length && args[i].startsWith("-")) i++;
  if (args.slice(0, i).includes("--test")) return true;
  const script = args[i];
  if (!script) return false;
  const name = basename(script);
  if (name === "jest.js" || name === "vitest.mjs") return true;
  if (!inner && name === "heavy-slot.mjs" && args[i + 1] === "run" && args[i + 2] === "--") return isRunner(args.slice(i + 3), true);
  return false;
}

// The assignments of a pure test command (`{ NAME: value }`), or null when the
// command is not one: every segment (split at `&&`, `;` and newlines outside
// quotes) is `cd`, `unset`, `export`, a `VAR=value` assignment or a runner,
// with at least one runner.
function parseTestCommand(command) {
  if (typeof command !== "string" || command.trim() === "") return null;
  if (Buffer.byteLength(command, "utf8") > MAX_COMMAND_BYTES) return null;
  if (E2E_TEXT.test(command) || unsafeShell(command)) return null;
  const assigns = {};
  const record = (word) => {
    const at = word.indexOf("=");
    assigns[word.slice(0, at)] = word.slice(at + 1);
  };
  let runners = 0;
  for (const seg of segments(command)) {
    const w = words(seg);
    let i = 0;
    while (i < w.length && ASSIGN_WORD.test(w[i])) record(w[i++]);
    const rest = w.slice(i);
    if (rest.length === 0) continue;
    const [cmd, ...args] = rest;
    if (cmd === "export") {
      for (const a of args) if (ASSIGN_WORD.test(a)) record(a);
      continue;
    }
    if (cmd === "unset") continue;
    if (cmd === "cd") {
      if (args.some(isE2eDir)) return null;
      continue;
    }
    if (!isRunner(rest)) return null;
    runners += 1;
  }
  return runners > 0 ? assigns : null;
}

// AC-3: `{ rewrite: true, command: "node .claude/hooks/test-output.mjs run --b64
// <base64>" }` for a pure test command, `{ rewrite: false }` otherwise — and
// whenever `FULL_OUTPUT=1` is a segment/assignment of the command or of `env`.
export function testOutputRewrite(command, env = {}) {
  if (env?.FULL_OUTPUT === "1") return { rewrite: false };
  const assigns = parseTestCommand(command);
  if (!assigns || assigns.FULL_OUTPUT === "1") return { rewrite: false };
  return { rewrite: true, command: PREFIX + Buffer.from(command, "utf8").toString("base64") };
}

// A heavy pipeline step (bash-output-filter:step): one segment, `node
// .claude/hooks/gate-mechanic.mjs …`, `…/gate-mutate.mjs …`, `…/wf.mjs round
// premutate` or `…/heavy-slot.mjs run -- node …/gate-mutate.mjs …`; every word
// of `[A-Za-z0-9_./:=@%+-]`, no quote, operator, redirection, `$(` or backtick.
// Shared by the PreToolUse hook and `step`.
const STEP_WORD = /^[A-Za-z0-9_./:=@%+-]+$/;
// A script of the engine in any form a step names it: `gated <name>` (two
// words, folded to `node <name>` here), `node .claude/hooks/<name>.mjs` or the
// engine's absolute path.
const STEP_HOOK = (name) => `.claude/hooks/${name}.mjs`;
const isStepHook = (word, name) => word === STEP_HOOK(name) || word === `gated:${name}` || namesScript(word, name);
function foldGated(w) {
  const out = [];
  for (let i = 0; i < w.length; i++) {
    if (w[i] === "gated" && i + 1 < w.length) out.push("node", `gated:${w[++i]}`);
    else out.push(w[i]);
  }
  return out;
}
export function isPipelineStep(command) {
  if (typeof command !== "string" || Buffer.byteLength(command, "utf8") > MAX_COMMAND_BYTES) return false;
  const raw = command.split(" ");
  if (!raw.every((x) => STEP_WORD.test(x))) return false;
  const w = foldGated(raw);
  if (w[0] !== "node") return false;
  const gate = (i) => isStepHook(w[i], "gate-mechanic") || isStepHook(w[i], "gate-mutate");
  if (gate(1)) return true;
  if (isStepHook(w[1], "wf")) return w[2] === "round" && w[3] === "premutate";
  if (isStepHook(w[1], "heavy-slot")) return w[2] === "run" && w[3] === "--" && w[4] === "node" && isStepHook(w[5], "gate-mutate");
  return false;
}

// -------------------------------------------------------------------- filter

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const JEST_SUMMARY = /^(?:Test Suites:|Tests:|Snapshots:|Time:)/;
// `Errors  1 error`: vitest's count of unhandled errors, which fail the run
// (exit 1) with every test green.
const VITEST_SUMMARY = /^(?:Test Files|Tests|Errors|Duration)\s{2,}\S/;
const NODE_SUMMARY = /^# (?:tests|pass|fail|cancelled|skipped|todo) \d+\s*$/;
const isSummary = (t) => JEST_SUMMARY.test(t) || VITEST_SUMMARY.test(t) || NODE_SUMMARY.test(t);
const indentOf = (line) => line.length - line.trimStart().length;
const FAIL_LINE = /^FAIL\b/;
// vitest's header of a failed test (` FAIL  file > suite > test`) or of a file
// that failed to load (` FAIL  file [ file ]`); jest's `FAIL <path>` has neither.
const isVitestFailHeader = (t) => FAIL_LINE.test(t) && (/ > /.test(t) || /\[ .+ \]\s*$/.test(t));
// The header of a vitest unhandled-error block: `⎯⎯ Unhandled Errors ⎯⎯` (the
// section, with its count) and each `⎯⎯ Unhandled Rejection ⎯⎯` /
// `⎯⎯ Unhandled Error ⎯⎯` under it.
const VITEST_UNHANDLED = /^⎯+\s*Unhandled (?:Errors?|Rejections?)\s*⎯+\s*$/;
// The one heavy-slot line that ends a run (row h). Its other lines — the
// queue position, the no-systemd notice — are notices: kept among the
// failure lines, they never stand for a recognised output on their own.
const HEAVY_PREEMPTED = /^heavy: preempted\b/;

function toLines(text) {
  const t = String(text ?? "").replace(ANSI, "");
  if (t === "") return [];
  const lines = t.split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

// The filtered lines of a test output (without the log line): the failure
// lines — jest `●` blocks up to the next `●`, the summary or the first
// non-blank line indented no deeper than their own `●` (a jest test failure's
// `●` sits at 2, so a passing suite's `console.log` or the next suite line
// ends it; jest-validate's `● Validation Error:` sits at 0, its reason at 2;
// a `● Console` block is logs, not a failure, and is dropped), vitest `FAIL`
// lines, the error block under a ` FAIL  file > … > test` header and each
// `⎯ Unhandled Errors|Error|Rejection ⎯` block (header kept, blank lines
// included) up to the closing `⎯` separator, the next `FAIL` or the summary,
// the error block after a `×` up to a blank line, node `not ok` and its
// indented YAML block, any line starting with `heavy:` — the first 200 of
// them, a `test-output: … <n> linhas omitidas` line past the cap, then every
// summary line, uncut. No failure line recognised — a heavy-slot notice alone
// is none — and no summary, or a summary with an `exit` other than 0 (a jest
// coverage threshold, any exit 1 with every test green) → the last 60 lines,
// without the summary lines among them, then the summary.
export function filterTestOutput(text, exit = 0) {
  const lines = toLines(text);
  const fail = [];
  const summary = [];
  const summaryAt = new Set();
  let recognised = false;
  let mode = null;
  // The indent of the line that opened the block: a `not ok`, a `●`.
  let base = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trimStart();
    if (mode === "yaml-open") {
      if (t === "---" && indentOf(line) > base) {
        fail.push(line);
        mode = "yaml";
        continue;
      }
      mode = null;
    } else if (mode === "yaml") {
      if (t === "" || indentOf(line) > base) {
        fail.push(line);
        if (t === "...") mode = null;
        continue;
      }
      mode = null;
    } else if (mode === "console") {
      // jest `● Console` (logs of a suite, passing or not) is no failure: its
      // indented block is dropped up to the next `●`, summary or suite line.
      if (!t.startsWith("●") && !isSummary(t) && (t === "" || indentOf(line) > 0)) continue;
      mode = null;
    } else if (mode === "jest") {
      // A jest block's own lines are blank or indented past its `●`: the
      // first other line — a passing suite's `console.log` in a --verbose run,
      // the next `FAIL`/`PASS` suite line, `Summary of all failing tests`, the
      // line after a jest-validate block — ends it, and is judged below.
      if (t !== "" && indentOf(line) <= base && !t.startsWith("●")) mode = null;
    } else if (mode === "vitest-block") {
      // The error under a vitest FAIL header (vitest 4 prints it there, not
      // under the `×`), or an unhandled error: the message, expected/received,
      // the `❯ file:line` frames — blank lines inside — up to the `⎯`
      // separator, which goes; an unhandled-error header opens the next block.
      if (t.startsWith("⎯")) {
        mode = null;
        if (!VITEST_UNHANDLED.test(t)) continue;
      } else if (!FAIL_LINE.test(t) && !isSummary(t)) {
        fail.push(line);
        continue;
      } else mode = null;
    }
    if (isSummary(t)) {
      summary.push(line);
      summaryAt.add(i);
      mode = null;
    } else if (VITEST_UNHANDLED.test(t)) {
      fail.push(line);
      mode = "vitest-block";
      recognised = true;
    } else if (/^●\s*Console\s*$/.test(t)) {
      mode = "console";
    } else if (t.startsWith("●")) {
      fail.push(line);
      mode = "jest";
      base = indentOf(line);
      recognised = true;
    } else if (mode === "jest") {
      fail.push(line);
    } else if (isVitestFailHeader(t)) {
      fail.push(line);
      mode = "vitest-block";
      recognised = true;
    } else if (mode === "vitest") {
      if (t === "") mode = null;
      else fail.push(line);
    } else if (FAIL_LINE.test(t)) {
      fail.push(line);
      recognised = true;
    } else if (line.startsWith("heavy:")) {
      fail.push(line);
      if (HEAVY_PREEMPTED.test(line)) recognised = true;
    } else if (t.startsWith("×")) {
      fail.push(line);
      mode = "vitest";
      recognised = true;
    } else if (/^not ok\b/.test(t)) {
      fail.push(line);
      mode = "yaml-open";
      base = indentOf(line);
      recognised = true;
    }
  }
  if (!recognised && (summary.length === 0 || (Number.isInteger(exit) && exit !== 0))) {
    const from = Math.max(0, lines.length - TAIL_LINES);
    return [...lines.slice(from).filter((_, k) => !summaryAt.has(from + k)), ...summary];
  }
  const shown = fail.slice(0, FAILURE_CAP);
  if (fail.length > FAILURE_CAP) shown.push(`test-output: teto de falhas atingido — ${fail.length - FAILURE_CAP} linhas omitidas`);
  return [...shown, ...summary];
}

const render = (text, logPath, exit) => [...filterTestOutput(text, exit), `test-output: log ${logPath}`].join("\n") + "\n";

// ----------------------------------------------------------------- run files

// `.claude/state/out/test-output/` of the worktree holding the cwd (the main
// checkout outside a worktree) — never the cwd itself.
async function outputDir() {
  const { heavyWorktreeRoot } = await import("./heavy-slot.mjs");
  const root = heavyWorktreeRoot(process.cwd()) || engineProject();
  return join(root, ".claude", "state", "out", "test-output");
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

// The runs of `dir`, newest first: `{ base, pid }` for each `<iso>-<pid>.log`.
function runsIn(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /-\d+\.log$/.test(f))
    .map((f) => f.slice(0, -".log".length))
    .sort()
    .reverse()
    .map((base) => ({ base, pid: Number(base.match(/-(\d+)$/)[1]) }));
}

// The wrapper of a run is alive: same pid and start time (the `.run` sidecar),
// or — without one — a pid that still answers.
async function runAlive(dir, run) {
  const meta = readJson(join(dir, `${run.base}.run`));
  if (meta && meta.pidStart != null) {
    const { pidAlive } = await import("./heavy-slot.mjs");
    return pidAlive(run.pid, meta.pidStart);
  }
  try {
    process.kill(run.pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

// Keeps the KEEP_LOGS newest logs; an older run still alive is left alone.
async function prune(dir) {
  for (const run of runsIn(dir).slice(KEEP_LOGS)) {
    if (!existsSync(join(dir, `${run.base}.exit`)) && (await runAlive(dir, run))) continue;
    for (const ext of [".log", ".exit", ".run", ".waited"]) rmSync(join(dir, run.base + ext), { force: true });
  }
}

// ----------------------------------------------------------------------- run

function decodeB64(payload) {
  if (typeof payload !== "string" || payload === "" || payload.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) return null;
  const text = Buffer.from(payload, "base64").toString("utf8");
  return Buffer.from(text, "utf8").toString("base64") === payload ? text : null;
}

async function runCommand(args, step = false) {
  if (step) {
    const decoded = args.length === 2 && args[0] === "--b64" ? decodeB64(args[1]) : null;
    if (decoded === null || !isPipelineStep(decoded)) {
      process.stderr.write("test-output: step refuses\n");
      return 2;
    }
    return execCommand(decoded, {}, true);
  }
  if (args.length !== 2 || args[0] !== "--b64") {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  const command = decodeB64(args[1]);
  if (command === null) {
    process.stderr.write("test-output: base64 inválido\n");
    return 2;
  }
  const assigns = testOutputRewrite(command, {}).rewrite ? parseTestCommand(command) : null;
  if (!assigns) {
    process.stderr.write("test-output: comando não é de teste\n");
    return 2;
  }
  return execCommand(command, assigns, false);
}

async function execCommand(command, assigns, step) {
  const { maskSecrets } = await import("./secret-mask.mjs");
  const { urlSecrets } = await import("./gate-testdb.mjs");
  const { pidStartOf } = await import("./heavy-slot.mjs");
  const dir = await outputDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const started = new Date().toISOString();
  const base = `${started}-${process.pid}`;
  const logPath = join(dir, `${base}.log`);
  const exitPath = join(dir, `${base}.exit`);
  const runPath = join(dir, `${base}.run`);
  const tag = assigns.TEST_TAG ?? process.env.TEST_TAG ?? null;
  const fd = openSync(logPath, "wx", 0o600);
  fchmodSync(fd, 0o600);
  writeFileSync(runPath, JSON.stringify({ tag, pid: process.pid, pidStart: pidStartOf(process.pid), started, ...(step ? { kind: "step" } : {}) }) + "\n", { mode: 0o600 });
  await prune(dir);

  const secrets = urlSecrets(process.env.DATABASE_URL_TEST);
  let logged = "";
  const put = (text) => {
    if (!text) return;
    const masked = maskSecrets(text, secrets);
    writeSync(fd, masked);
    logged += masked;
  };
  // Whole lines only reach the mask and the log; each stream keeps its tail.
  const pending = { out: "", err: "" };
  const feed = (key) => (chunk) => {
    const s = pending[key] + chunk;
    const cut = s.lastIndexOf("\n");
    if (cut < 0 && s.length < PENDING_FLUSH) {
      pending[key] = s;
      return;
    }
    const upTo = cut < 0 ? s.length : cut + 1;
    pending[key] = s.slice(upTo);
    put(s.slice(0, upTo));
  };

  const child = spawn("bash", ["-c", command], { cwd: process.cwd(), env: process.env, stdio: ["inherit", "pipe", "pipe"] });
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", feed("out"));
  child.stderr.on("data", feed("err"));
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    process.on(sig, () => {
      try {
        child.kill(sig);
      } catch {
        /* already gone */
      }
    });
  }

  return new Promise((done) => {
    let finished = false;
    const finish = (exit) => {
      if (finished) return;
      finished = true;
      for (const key of ["out", "err"]) if (pending[key]) put(`${pending[key]}\n`);
      closeSync(fd);
      const record = { exit, tag, pid: process.pid, started, ended: new Date().toISOString(), ...(step ? { kind: "step" } : {}) };
      writeFileSync(`${exitPath}.tmp`, JSON.stringify(record) + "\n", { mode: 0o600 });
      renameSync(`${exitPath}.tmp`, exitPath);
      rmSync(runPath, { force: true });
      process.stdout.write(step ? logged : render(logged, logPath, exit));
      done(exit);
    };
    child.on("error", (e) => {
      put(`test-output: ${e.message}\n`);
      finish(127);
    });
    child.on("close", (code, signal) => finish(signal ? 128 + (constants.signals[signal] ?? 0) : (code ?? 1)));
  });
}

// ---------------------------------------------------------------------- wait

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// The length in ms of one second of the wait clock (the test seam of the
// header): TEST_OUTPUT_SECOND_MS when it is a positive number, else 1000.
function secondMs() {
  const v = Number(process.env.TEST_OUTPUT_SECOND_MS);
  return Number.isFinite(v) && v > 0 ? v : 1000;
}

const tagOf = (dir, run) => (readJson(join(dir, `${run.base}.run`)) ?? readJson(join(dir, `${run.base}.exit`)))?.tag ?? null;
const waitedPath = (dir, run) => join(dir, `${run.base}.waited`);
const handedOut = (dir, run) => existsSync(waitedPath(dir, run));

// A run is settled once it wrote its `.exit` or its wrapper is gone.
async function settled(dir, run) {
  return existsSync(join(dir, `${run.base}.exit`)) || !(await runAlive(dir, run));
}

// The newest run of the selection (every run, or the runs of `tag`):
// `{ run, reported }` — `run` when no `wait` handed it out yet, else
// `reported` (a later `wait` takes only a newer run); either null.
function pickRun(dir, tag) {
  for (const run of runsIn(dir)) {
    if (tag !== null && tagOf(dir, run) !== tag) continue;
    if (handedOut(dir, run)) return { run: null, reported: run };
    return { run, reported: null };
  }
  return { run: null, reported: null };
}

// The pick of a `wait`: the newest run of the selection still running, taken
// at once; else, at the end of the grace, the newest of the selection. A run
// that already settled and was never handed out may be a result its caller
// already saw (a foreground run: `run` cannot tell it from a background one),
// so a launch issued in the same breath as the `wait` gets the grace to
// register as a newer run and win over it.
async function pickAfterGrace(dir, tag, graceEnd) {
  for (;;) {
    const pick = pickRun(dir, tag);
    if (pick.run && !(await settled(dir, pick.run))) return pick;
    const left = graceEnd - Date.now();
    if (left <= 0) return pick;
    await pause(Math.max(1, Math.min(POLL_MS, left)));
  }
}

// Without --tag, the runs that make the newest `run` ambiguous — any of them
// may be the caller's: every other run never handed out, while it or `run`
// still runs. With all of them settled the newest is handed out (whoever
// launched it): the wrapper cannot tell whose run is whose, a tag can.
async function rivals(dir, run) {
  const running = !(await settled(dir, run));
  const out = [];
  for (const r of runsIn(dir)) {
    if (r.base === run.base || handedOut(dir, r)) continue;
    if (running || !(await settled(dir, r))) out.push(r);
  }
  return out;
}

async function waitCommand(args) {
  let tag = null;
  let max = WAIT_DEFAULT_S;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--tag" && i + 1 < args.length) tag = args[++i];
    else if (args[i] === "--max") {
      const v = args[++i];
      if (typeof v !== "string" || !/^\d+$/.test(v) || Number(v) <= 0) {
        process.stderr.write("test-output: --max inválido\n");
        return 2;
      }
      max = Math.min(Number(v), WAIT_CAP_S);
    } else {
      process.stderr.write(`${USAGE}\n`);
      return 2;
    }
  }
  const unit = secondMs();
  const dir = await outputDir();
  const deadline = Date.now() + max * unit;
  const graceEnd = Math.min(Date.now() + WAIT_GRACE_S * unit, deadline);
  // Untagged: refused as soon as the newest run is ambiguous — before the
  // grace, and again on the run the grace settles on.
  const ambiguous = async (candidate) => {
    if (tag !== null || !candidate) return false;
    const others = await rivals(dir, candidate);
    if (!others.length) return false;
    process.stderr.write(
      `test-output: ${others.length + 1} execuções nesta worktree sem entrega, ao menos uma em andamento — a mais nova pode ser de outro agente; ` +
        "rode o teste com TEST_TAG=<tag> (nova a cada lançamento) e espere com wait --tag <tag>\n"
    );
    return true;
  };
  if (await ambiguous(pickRun(dir, tag).run)) return 2;
  const { run, reported } = await pickAfterGrace(dir, tag, graceEnd);
  if (!run) {
    if (reported) process.stderr.write(`test-output: nenhuma execução nova — a última já foi entregue: ${join(dir, `${reported.base}.log`)}\n`);
    else process.stderr.write("test-output: nenhuma execução\n");
    return 2;
  }
  if (await ambiguous(run)) return 2;
  const logPath = join(dir, `${run.base}.log`);
  const exitPath = join(dir, `${run.base}.exit`);
  // Reported once: a later `wait` of this selection takes only a newer run.
  const handOut = () => {
    try {
      writeFileSync(waitedPath(dir, run), "", { mode: 0o600 });
    } catch {
      /* pruned meanwhile: nothing left to hand out twice */
    }
  };
  const ended = (rec) => {
    const exit = Number.isInteger(rec.exit) && rec.exit >= 0 && rec.exit <= 255 ? rec.exit : 1;
    const body = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
    process.stdout.write(rec.kind === "step" ? body : render(body, logPath, exit));
    handOut();
    return exit;
  };
  for (;;) {
    const rec = readJson(exitPath);
    if (rec) return ended(rec);
    if (!(await runAlive(dir, run))) {
      const late = readJson(exitPath);
      if (late) return ended(late);
      process.stdout.write(`test-output: execução morreu sem exit — ${logPath}\n`);
      handOut();
      return 125;
    }
    const left = deadline - Date.now();
    if (left <= 0) {
      process.stdout.write(`test-output: ainda rodando — ${logPath}\n`);
      return 124;
    }
    await pause(Math.min(POLL_MS, left));
  }
}

// ----------------------------------------------------------------- wait-agent

// The text of a tool_result / message content: a string, or its text blocks.
function blockText(c) {
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return "";
  return c.filter((b) => b && b.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n");
}

const INTERRUPTS = new Set(["[Request interrupted by user]", "[Request interrupted by user for tool use]"]);
// The sentence the harness writes for a Bash call that went to the background:
// launched there, or moved there at 180 s or at its own timeout. The id ends
// before the `.` or `)` that closes it.
const BASH_LAUNCH = /^Command (?:running in background with ID: |was moved to the background \(ID: |did not complete within its \S+ timeout and was moved to the background \(ID: )([^\s)]*[^\s).])/;
// The note the harness may add under that sentence.
const BASH_CWD_NOTE = /^Session cwd remains /;
const TASK_ID = /<task-id>([^<]*)<\/task-id>/g;
const END_REASONS = new Set(["end_turn", "stop_sequence"]);

// The id of the task a tool result launched, else null. A Bash result carries
// the sentence on its last line, after the stdout of the command (and before the
// cwd note, when there is one): anywhere else it is output that quotes it.
function launchedTask(tool, result) {
  const t = blockText(result);
  if (tool === "Agent") return t.startsWith("Async agent launched successfully") ? (/agentId: (\S+)/.exec(t)?.[1] ?? null) : null;
  if (tool !== "Bash") return null;
  const lines = t.split("\n").filter((l) => l.trim() !== "");
  if (BASH_CWD_NOTE.test(lines.at(-1) ?? "")) lines.pop();
  return BASH_LAUNCH.exec(lines.at(-1) ?? "")?.[1] ?? null;
}

// The text of a transcript line that tells a task ended, else null: a `user` line
// or, most often, a `queued_command` attachment, both of origin task-notification.
function noticeText(rec) {
  if (rec.type === "user") return rec.origin?.kind === "task-notification" ? blockText(rec.message?.content) : null;
  const a = rec.type === "attachment" ? rec.attachment : null;
  return a?.type === "queued_command" && a.origin?.kind === "task-notification" ? blockText(a.prompt) : null;
}

// A message holding only thinking is a step of the worker, whatever its stop_reason.
const onlyThinking = (c) => Array.isArray(c) && c.length > 0 && c.every((b) => b?.type === "thinking" || b?.type === "redacted_thinking");

// The end of a transcript: null while the worker still runs (or is paused),
// else `{ report, stopped, settle }`: report null with no stopped = it ended with
// none; stopped = a reason the worker stopped without ending its turn; settle
// true = decided by an assistant line, so it counts only once the file stays
// unchanged. The last line is the last `assistant`/`user` one; other lines count
// only as a task's end notice. A turn closed with no handback while a launched
// task lacks its notice is a pause, even once idle with `finished` (`lapsed`): the
// harness sets `finished: true` on a paused worker too.
function agentEnd(text, lapsed) {
  let last = null;
  let handback = null;
  const uses = new Map();
  const pending = new Set();
  for (const line of text.split("\n")) {
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (!rec || typeof rec !== "object") continue;
    for (const [, id] of (noticeText(rec) ?? "").matchAll(TASK_ID)) pending.delete(id);
    if (rec.type !== "assistant" && rec.type !== "user") continue;
    last = rec;
    const content = rec.message?.content;
    if (!Array.isArray(content)) continue;
    for (const b of content) {
      if (rec.type === "assistant" && b?.type === "tool_use") {
        if (b.name === "SubagentHandback") handback = typeof b.input?.message === "string" ? b.input.message : "";
        else if (typeof b.id === "string") uses.set(b.id, b.name);
      } else if (rec.type === "user" && b?.type === "tool_result") {
        const id = launchedTask(uses.get(b.tool_use_id), b.content);
        if (id !== null) pending.add(id);
      }
    }
  }
  const settle = last?.type === "assistant";
  const msg = last?.message;
  const synthetic = settle && msg?.model === "<synthetic>";
  const turnClosed = settle && !synthetic && END_REASONS.has(msg?.stop_reason);
  if (turnClosed && !handback && pending.size > 0) return null;
  let stopped = null;
  let done = false;
  if (synthetic) stopped = "erro da API";
  else if (settle) done = turnClosed && !onlyThinking(msg?.content);
  else {
    done = last?.toolEndsTurn === true;
    if (!done && Array.isArray(msg?.content) && msg.content.some((b) => b && b.type === "text" && INTERRUPTS.has(b.text))) stopped = "interrompido";
  }
  if (!done && !stopped && lapsed) stopped = "sem fim no transcript";
  if (!done && !stopped) return null;
  if (handback) return { report: handback, settle };
  if (stopped) return { stopped, settle };
  const t = settle ? blockText(msg?.content) : "";
  return { report: t !== "" ? t : null, settle };
}

// `finished: true` in the .meta.json of the same base name as the real file: the
// output file the Agent tool hands out (`tasks/<id>.output`) is a symlink to
// `subagents/agent-<id>.jsonl`, and the meta sits beside the real file only.
// Anything else (missing, unreadable, invalid, other value, a path that does not
// resolve) is false. Read afresh each time.
function workerFinished(file) {
  try {
    return JSON.parse(readFileSync(realpathSync(file).replace(/\.[^./]*$/, "") + ".meta.json", "utf8"))?.finished === true;
  } catch {
    return false;
  }
}

async function waitAgentCommand(args) {
  let file = null;
  let max = WAIT_DEFAULT_S;
  let badMax = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--max") {
      const v = args[++i];
      if (typeof v !== "string" || !/^\d+$/.test(v) || Number(v) <= 0) badMax = true;
      else max = Math.min(Number(v), WAIT_CAP_S);
    } else if (file === null) file = args[i];
    else {
      process.stderr.write(`${USAGE}\n`);
      return 2;
    }
  }
  if (file === null) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  if (badMax) {
    process.stderr.write("test-output: --max inválido\n");
    return 2;
  }
  const unit = secondMs();
  const start = Date.now();
  const deadline = start + max * unit;
  const settleMs = WAIT_SETTLE_S * unit;
  // The settle counts from the start for a file that never changes during this
  // wait, so it always ends by deadline + settle, however late the first read.
  let seen = null;
  let changedAt = start;
  for (;;) {
    let text;
    let mtimeMs;
    let shape;
    try {
      const st = statSync(file);
      if (!st.isFile()) throw new Error("not a file");
      mtimeMs = st.mtimeMs;
      shape = `${st.size}:${st.mtimeMs}`;
      text = readFileSync(file, "utf8");
    } catch {
      process.stderr.write(`test-output: worker sem arquivo — ${file}\n`);
      return 2;
    }
    const now = Date.now();
    if (seen !== null && shape !== seen) changedAt = now;
    seen = shape;
    // Idleness alone never ends a run: only a worker its harness marked finished,
    // idle past the grace on the real clock (not the test clock).
    const end = agentEnd(text, now - mtimeMs >= WAIT_STOPPED_GRACE_S * 1000 && workerFinished(file));
    if (end && (!end.settle || now - changedAt >= settleMs)) {
      if (end.stopped) {
        process.stdout.write(`test-output: worker parado — ${end.stopped} — ${file}\n`);
        return 3;
      }
      process.stdout.write(end.report ? `${end.report}\n` : `test-output: worker terminou sem relatório — ${file}\n`);
      return 0;
    }
    // Only an end still settling may pass the deadline, and only by the settle.
    const left = (end ? deadline + settleMs : deadline) - now;
    if (left <= 0) {
      const idle = Math.max(0, Math.floor((now - mtimeMs) / 60000));
      process.stdout.write(`test-output: worker ainda rodando — idle ${idle} min — ${file}\n`);
      return 124;
    }
    await pause(Math.min(POLL_MS, left));
  }
}

// ----------------------------------------------------------------------- cap

const CAP_LIMIT = 8000;
const CAP_PART = 3500;
const CAP_KEEP = 20;
const CAP_EXIT_LINE = /\n@@bash-cap-exit:(\d{1,3})\n$/;
// Memory stays bounded whatever the size of the output (R-2): the text goes
// to the log as it arrives, and only these are kept — the first
// CAP_HEAD_KEEP and the last CAP_TAIL_KEEP UTF-16 units (a head or tail shown
// is at most CAP_PART code points of raw text; the rest is the context its
// mask reads), the whole text only while it may still pass as it is
// (≤ CAP_LIMIT code points), and the last CAP_HOLD units, where the exit line
// may still be.
const CAP_HEAD_KEEP = 16 * 1024;
const CAP_TAIL_KEEP = 16 * 1024;
const CAP_HOLD = 64;
// A line too long to keep whole is cut only at a neutral point (neutralCut).
// The log writes a line still open once it holds PENDING_FLUSH units, up to a
// cut that leaves at least CAP_LOG_OPEN of it open, and tries again every
// CAP_LOG_RETRY units more; past CAP_LOG_HOLD with no such cut, the rest of
// the line goes to the log as `***`. The tail cuts such a line the same way,
// every CAP_TAIL_RETRY units, and past CAP_TAIL_HOLD keeps none of the rest of
// it.
const CAP_LOG_OPEN = 4096;
const CAP_LOG_RETRY = PENDING_FLUSH / 4;
const CAP_LOG_HOLD = 2 * PENDING_FLUSH;
const CAP_TAIL_RETRY = 4 * CAP_TAIL_KEEP;
const CAP_TAIL_HOLD = 16 * CAP_TAIL_KEEP;
// neutralCut: its tries, the step back after the n-th (CUT_STEP << n), and how
// far back of a point it looks for a blank to cut after.
const CUT_TRIES = 6;
const CUT_STEP = 4096;
const CUT_SEARCH = 4096;

const isHigh = (u) => u >= 0xd800 && u <= 0xdbff;
const isLow = (u) => u >= 0xdc00 && u <= 0xdfff;
const pairAt = (s, i) => isHigh(s.charCodeAt(i)) && isLow(s.charCodeAt(i + 1));

// Code points of a string (a surrogate pair is one).
function cpCount(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++, n++) if (pairAt(s, i)) i++;
  return n;
}

// The first / last `n` code points of `s` (all of it when shorter).
function cpPrefix(s, n) {
  let i = 0;
  for (let k = 0; k < n && i < s.length; k++) i += pairAt(s, i) ? 2 : 1;
  return s.slice(0, i);
}
function cpSuffix(s, n) {
  let i = s.length;
  for (let k = 0; k < n && i > 0; k++) i -= i >= 2 && pairAt(s, i - 2) ? 2 : 1;
  return s.slice(i);
}

// A unit index of `s` moved back off the middle of a surrogate pair.
const pairSafe = (s, i) => (i > 0 && i < s.length && pairAt(s, i - 1) ? i - 1 : i);

// The pieces of a text, each line with its `\n` (the last one may have none).
const linePieces = (text) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

// maskSecrets with the DATABASE_URL_TEST secrets, as the FACTS mask, and the
// context a text masked in pieces needs (secret-mask's fragmentContext);
// loaded once, and only for an output that may be cut.
let capToolsLoad = null;
function capTools() {
  capToolsLoad ??= (async () => {
    const { fragmentContext, maskSecrets } = await import("./secret-mask.mjs");
    const { urlSecrets } = await import("./gate-testdb.mjs");
    const secrets = urlSecrets(process.env.DATABASE_URL_TEST);
    return { mask: (t) => maskSecrets(t, secrets), newContext: fragmentContext };
  })();
  return capToolsLoad;
}

// A cut at or below `i` (≥ 1): just after the last blank at most CUT_SEARCH
// units back, else `i` itself (moved off a surrogate pair).
function cutBefore(text, i) {
  const blank = Math.max(text.lastIndexOf(" ", i - 1), text.lastIndexOf("\t", i - 1));
  return blank !== -1 && blank >= i - CUT_SEARCH ? blank + 1 : pairSafe(text, i);
}

// The neutral cut of `text` — a line that goes on past it, its start read in
// context `ctx` — nearest at or below `limit`: a point where the two sides,
// each masked in its own context, give what the whole masks to; so no piece
// ends inside a secret the whole text masks. → { cut, masked, next } (`masked`:
// the side before it, masked; `next`: the context after it), or null when
// CUT_TRIES tries find none.
function neutralCut(text, ctx, limit, mask) {
  const whole = ctx.mask(text, mask, true);
  let c = limit;
  for (let n = 0; n < CUT_TRIES && c >= 1; n++) {
    c = cutBefore(text, c);
    if (c < 1) return null;
    const side = text.slice(0, c);
    const masked = ctx.mask(side, mask);
    let back = CUT_STEP << n;
    if (whole.startsWith(masked)) {
      const next = ctx.clone();
      next.feed(side);
      const rest = next.mask(text.slice(c), mask, true);
      if (masked.length + rest.length === whole.length && whole.endsWith(rest)) return { cut: c, masked, next };
    } else {
      // Back at least past the point where the side parts from the whole.
      let same = 0;
      while (same < masked.length && masked.charCodeAt(same) === whole.charCodeAt(same)) same++;
      back = Math.max(back, masked.length - same);
    }
    c -= back;
  }
  return null;
}

// The `mask` of the tail's ends: each text asked is a suffix of `buf`, masked
// in the context its start has in the whole output (`ctx`: the context at
// `buf`'s start).
function suffixMasker(buf, ctx, mask) {
  let at = 0;
  let here = ctx.clone();
  return (text) => {
    const from = buf.length - text.length;
    if (from < at) {
      here = ctx.clone();
      at = 0;
    }
    here.feed(buf.slice(at, from));
    at = from;
    return here.mask(text, mask);
  };
}

// Keeps the CAP_KEEP newest logs of the cap dir.
function pruneCapLogs(dir) {
  const logs = readdirSync(dir)
    .filter((f) => f.endsWith(".log"))
    .sort()
    .reverse();
  for (const old of logs.slice(CAP_KEEP)) rmSync(join(dir, old), { force: true });
}

// The log of a cut output: a 0600 file of a random name, created exclusive in
// the 0700 `bash-cap` dir of the state `out` dir, written masked as the text
// arrives. Null when it cannot be created (no write permission, a symlinked
// dir, any error). Each piece is masked in the context of the text before it
// (fragmentContext: a configuration file of a diff, a line already begun), so
// the log is the whole text masked: whole lines as they come; a line still
// open once it holds PENDING_FLUSH units, only up to a neutral cut. `close()`
// → its path, or null when a write failed (file removed).
async function openCapLog(mask, newContext) {
  let dir;
  let path;
  let fd;
  try {
    const { factsFilePath } = await import("./gate-mechanic.mjs");
    const { heavyWorktreeRoot } = await import("./heavy-slot.mjs");
    const root = heavyWorktreeRoot(process.cwd()) || engineProject();
    dir = join(dirname(factsFilePath(root, 1)), "bash-cap");
    let st = null;
    try {
      st = lstatSync(dir);
    } catch {
      /* not there yet */
    }
    if (st && (st.isSymbolicLink() || !st.isDirectory())) return null;
    if (!st) mkdirSync(dir, { recursive: true, mode: 0o700 });
    path = join(dir, `${Date.now().toString(36).padStart(9, "0")}-${randomBytes(8).toString("hex")}.log`);
    fd = openSync(path, "wx", 0o600);
    fchmodSync(fd, 0o600);
  } catch {
    if (fd !== undefined) {
      closeSync(fd);
      rmSync(path, { force: true });
    }
    return null;
  }
  let ok = true;
  // The line still open (no `\n` yet), from where `ctx` stands; the length it
  // is cut at next; whether the rest of it went to the log as `***`.
  let ctx = newContext();
  let open = "";
  let retryAt = 0;
  let dropping = false;
  const put = (masked) => {
    if (!ok || masked === "") return;
    try {
      writeSync(fd, masked);
    } catch {
      ok = false;
    }
  };
  const write = (text) => {
    put(ctx.mask(text, mask));
    ctx.feed(text);
  };
  const cutOpen = () => {
    const at = neutralCut(open, ctx, open.length - CAP_LOG_OPEN, mask);
    if (at) {
      put(at.masked);
      ctx = at.next;
      open = open.slice(at.cut);
      retryAt = 0;
      return;
    }
    retryAt = open.length + CAP_LOG_RETRY;
    if (open.length < CAP_LOG_HOLD) return;
    put("***");
    ctx.feed(open);
    open = "";
    retryAt = 0;
    dropping = true;
  };
  return {
    add(s) {
      let text = s;
      if (dropping) {
        const nl = text.indexOf("\n");
        ctx.feed(nl === -1 ? text : text.slice(0, nl));
        if (nl === -1) return;
        dropping = false;
        text = text.slice(nl);
      }
      const cut = text.lastIndexOf("\n");
      if (cut !== -1) {
        write(open + text.slice(0, cut + 1));
        open = text.slice(cut + 1);
        retryAt = 0;
      } else open += text;
      if (open.length >= Math.max(PENDING_FLUSH, retryAt)) cutOpen();
    },
    close() {
      if (!dropping) write(open);
      try {
        closeSync(fd);
      } catch {
        ok = false;
      }
      if (!ok) {
        rmSync(path, { force: true });
        return null;
      }
      try {
        pruneCapLogs(dir);
      } catch {
        /* the log itself is saved */
      }
      return path;
    },
  };
}

// The largest count ≤ n of `pieces`, taken from the start (or the end), whose
// MASKED text fits CAP_PART code points (a mask can lengthen a line:
// `x://a@` → `x://***@`) — first estimated from the masked lines of the
// block (masking keeps the lines), then checked on the mask of the count
// itself. → { n, text }.
function fitMasked(pieces, n, fromEnd, mask) {
  const take = (k) => (fromEnd ? pieces.slice(pieces.length - k) : pieces.slice(0, k)).join("");
  let text = mask(take(n));
  if (n === 0 || cpCount(text) <= CAP_PART) return { n, text };
  const block = fromEnd ? pieces.slice(pieces.length - n) : pieces.slice(0, n);
  const masked = text.split("\n");
  if (masked.length === n + (block[n - 1].endsWith("\n") ? 1 : 0)) {
    const lens = block.map((p, i) => cpCount(masked[i]) + (p.endsWith("\n") ? 1 : 0));
    if (fromEnd) lens.reverse();
    let k = 0;
    let sum = 0;
    while (k < n && sum + lens[k] <= CAP_PART) sum += lens[k++];
    n = k;
    text = mask(take(n));
  }
  while (n > 0 && cpCount(text) > CAP_PART) text = mask(take(--n));
  return { n, text };
}

// A line that does not fit, cut inside: the longest raw prefix (suffix, with
// `fromEnd`) of at most CAP_PART code points whose mask fits CAP_PART and is
// itself a prefix (suffix) of the masked line — a cut never shows a piece of
// a secret the whole line masks (`x://user:pa|ss@h`). `wholeMask`: the mask
// of the whole line (of one that goes on past the buffer, too). → { text, chars }.
function cutMasked(line, fromEnd, mask, wholeMask = mask) {
  const whole = wholeMask(line);
  const part = fromEnd ? cpSuffix : cpPrefix;
  let k = Math.min(CAP_PART, cpCount(line));
  for (;;) {
    const text = mask(part(line, k));
    const over = cpCount(text) - CAP_PART;
    if (over > 0) {
      k = Math.max(0, k - over);
      continue;
    }
    if (fromEnd ? whole.endsWith(text) : whole.startsWith(text)) return { text, chars: k };
    // Drop at least what the text shows past the point where it parts from
    // the masked line.
    let same = 0;
    while (same < text.length && (fromEnd ? text[text.length - 1 - same] === whole[whole.length - 1 - same] : text[same] === whole[same])) same++;
    const kept = fromEnd ? text.slice(text.length - same) : text.slice(0, same);
    k = Math.max(0, k - Math.max(1, cpCount(text) - cpCount(kept)));
  }
}

// The head (or, with `fromEnd`, the tail) of a cut output from the units kept
// at that end: the whole lines whose raw and masked text both fit CAP_PART
// code points — or, when the first (last) line does not, that line cut
// inside. `complete`: the buffer's first (head: last) piece is a whole line —
// the tail buffer starts at a line start, the head buffer holds the whole
// output. `mask` masks the texts of the buffer as in the whole output;
// `openMask`, a head line the buffer's end cuts (one that goes on past it).
// → { text, lines, chars } (`chars`: raw code points shown).
function capEnd(buf, { fromEnd, complete, mask, openMask = mask }) {
  const pieces = linePieces(buf);
  // A piece cut by the buffer's own end (head) or start (tail) is no line.
  let usable = pieces.length;
  if (!complete && pieces.length && (fromEnd || !buf.endsWith("\n"))) usable -= 1;
  const at = (i) => (fromEnd ? pieces[pieces.length - 1 - i] : pieces[i]);
  let n = 0;
  let raw = 0;
  while (n < usable && raw + cpCount(at(n)) <= CAP_PART) raw += cpCount(at(n++));
  const fit = fitMasked(pieces, n, fromEnd, mask);
  if (fit.n > 0) {
    const shown = fromEnd ? pieces.slice(pieces.length - fit.n) : pieces.slice(0, fit.n);
    return { text: fit.text, lines: fit.n, chars: cpCount(shown.join("")) };
  }
  const cutByEnd = !fromEnd && usable < pieces.length && pieces.length === 1;
  const { text, chars } = cutMasked(at(0) ?? "", fromEnd, mask, cutByEnd ? openMask : mask);
  return { text, lines: 0, chars };
}

// What `cap` has seen of its stdin, in bounded memory: the counts, the units
// kept at each end, the whole text while it is short, and the log once it is
// not. The tail buffer starts at a line start or at a neutral cut of a long
// line; `tailCtx` is the context of the text before it (`tailDrop`: no such
// cut was found, and the rest of that line is not kept).
function capStream() {
  const st = { held: "", units: 0, chars: 0, newlines: 0, endsNl: false, head: "", tail: "", tailCtx: null, tailRetryAt: 0, tailDrop: false, short: "", log: undefined };
  let tools = null;
  const trimTail = () => {
    const limit = st.tail.length - CAP_TAIL_KEEP;
    const nl = st.tail.lastIndexOf("\n", limit - 1);
    if (nl !== -1) {
      st.tailCtx.feed(st.tail.slice(0, nl + 1));
      st.tail = st.tail.slice(nl + 1);
      st.tailRetryAt = 0;
      return;
    }
    if (st.tail.length < st.tailRetryAt) return;
    const at = neutralCut(st.tail, st.tailCtx, limit, tools.mask);
    if (at) {
      st.tailCtx = at.next;
      st.tail = st.tail.slice(at.cut);
      st.tailRetryAt = 0;
      return;
    }
    st.tailRetryAt = st.tail.length + CAP_TAIL_RETRY;
    if (st.tail.length < CAP_TAIL_HOLD) return;
    st.tailCtx.feed(st.tail);
    st.tail = "";
    st.tailRetryAt = 0;
    st.tailDrop = true;
  };
  const addTail = (s) => {
    let text = s;
    if (st.tailDrop) {
      const nl = text.indexOf("\n");
      st.tailCtx.feed(nl === -1 ? text : text.slice(0, nl + 1));
      if (nl === -1) return;
      st.tailDrop = false;
      text = text.slice(nl + 1);
    }
    st.tail += text;
    if (tools && st.tail.length > 2 * CAP_TAIL_KEEP) trimTail();
  };
  const commit = (s) => {
    if (s === "") return;
    st.units += s.length;
    st.chars += cpCount(s);
    for (let i = s.indexOf("\n"); i !== -1; i = s.indexOf("\n", i + 1)) st.newlines++;
    st.endsNl = s.endsWith("\n");
    if (st.head.length < CAP_HEAD_KEEP) st.head += s.slice(0, CAP_HEAD_KEEP - st.head.length);
    addTail(s);
    if (st.log) st.log.add(s);
    else if (st.log === undefined) st.short += s;
  };
  const stream = {
    st,
    // The mask and the tail's context, loaded before the output may pass
    // CAP_LIMIT units (the tail is cut only past twice CAP_TAIL_KEEP).
    async ready() {
      if (!tools) {
        tools = await capTools();
        st.tailCtx ??= tools.newContext();
      }
      return tools;
    },
    // Decoded text in; all but the last CAP_HOLD units committed.
    feed(s) {
      st.held += s;
      if (st.held.length <= CAP_HOLD) return;
      const cut = pairSafe(st.held, st.held.length - CAP_HOLD);
      commit(st.held.slice(0, cut));
      st.held = st.held.slice(cut);
    },
    // The end of the stream: the exit line stripped from what is held; its
    // exit code, or null when there is none.
    end() {
      const m = CAP_EXIT_LINE.exec(st.held);
      const code = m ? Number(m[1]) : null;
      commit(m ? st.held.slice(0, m.index) : st.held);
      st.held = "";
      return code;
    },
    // Past CAP_LIMIT and no log yet: open it, with what came so far.
    async logIfLong() {
      if (st.log !== undefined || st.chars <= CAP_LIMIT) return;
      const { mask, newContext } = await stream.ready();
      st.log = await openCapLog(mask, newContext);
      if (st.log) st.log.add(st.short);
      st.short = "";
    },
  };
  return stream;
}

// The visible text of a stream that ended (trailer stripped).
async function capVisible(stream) {
  const { st } = stream;
  if (st.chars <= CAP_LIMIT) return st.short;
  const { mask, newContext } = await stream.ready();
  await stream.logIfLong();
  const log = st.log ? st.log.close() : null;
  const lines = st.newlines + (st.endsNl ? 0 : 1);
  // The head starts the output: masked as it is. The tail is masked in the
  // context of the text before it.
  const openMask = (t) => newContext().mask(t, mask, true);
  const head = capEnd(st.head, { fromEnd: false, complete: st.head.length === st.units, mask, openMask });
  const tail = capEnd(st.tail, { fromEnd: true, complete: !st.tailCtx.mid(), mask: suffixMasker(st.tail, st.tailCtx, mask) });
  // A line longer than the part is cut inside: the cut is then in characters.
  const where = head.lines === 0 || tail.lines === 0 ? `chars ${head.chars + 1}-${st.chars - tail.chars}` : `lines ${head.lines + 1}-${lines - tail.lines}`;
  const note = `[output cut: ${st.chars} chars, ${lines} lines; ${where} not shown; full output: ${log ?? "not saved"} — Read it with offset/limit]`;
  const h = head.text;
  return `${h}${h === "" || h.endsWith("\n") ? "" : "\n"}${note}\n${tail.text}`;
}

async function capCommand() {
  const { StringDecoder } = await import("node:string_decoder");
  const decoder = new StringDecoder("utf8");
  const stream = capStream();
  // The mask is loaded before the text that may take the output past
  // CAP_LIMIT goes in.
  const take = async (text) => {
    const { st } = stream;
    if (st.units + st.held.length + text.length > CAP_LIMIT) await stream.ready();
    stream.feed(text);
    await stream.logIfLong();
  };
  let interrupted = false;
  let stop;
  const stopped = new Promise((r) => (stop = r));
  process.on("SIGTERM", () => {
    interrupted = true;
    stop(null);
  });
  // One chunk at a time: the pipe waits while a chunk is masked and logged.
  const chunks = process.stdin[Symbol.asyncIterator]();
  for (;;) {
    const next = chunks.next();
    next.catch(() => {});
    let r;
    try {
      r = await Promise.race([next, stopped]);
    } catch {
      break;
    }
    if (r === null || r.done) break;
    await take(decoder.write(r.value));
  }
  await take(decoder.end());
  const code = stream.end();
  const exit = interrupted ? 143 : (code ?? 1);
  let visible = await capVisible(stream);
  if (interrupted) visible += `${visible === "" || visible.endsWith("\n") ? "" : "\n"}(interrupted)\n`;
  process.stdout.write(visible);
  return exit;
}

// ---------------------------------------------------------------------- main

async function main() {
  const [sub, ...args] = process.argv.slice(2);
  let code;
  if (sub === "run") code = await runCommand(args);
  else if (sub === "wait") code = await waitCommand(args);
  else if (sub === "wait-agent") code = await waitAgentCommand(args);
  else if (sub === "cap") code = await capCommand();
  else if (sub === "step") code = await runCommand(args, true);
  else {
    process.stderr.write(`${USAGE}\n`);
    code = 2;
  }
  return exitAfterFlush(code);
}

import { runAsMain } from './run-as-main.mjs';
const mainArgv1 = process.argv[1];
const mainUrl = import.meta.url;
if (runAsMain(mainArgv1, mainUrl)) main();
