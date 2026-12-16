// PreToolUse gate for Edit|Write|MultiEdit|Bash (and NotebookEdit, by its
// `notebook_path`, for the files only hooks write).
// Enforces the pipeline stage order: implementation source cannot be written
// before a spec and tests exist. When no work item is active, edits are free.
// Bash is gated too, so the stage order cannot be bypassed with shell
// redirects (`>`/`>>`), `tee`, `sed -i`, `mv`/`cp`, or `touch`.
// The TEST LOCK gates Edit/Write only (pipeline-examples-autonomy AC-43): a
// list of "commands that write a test" is never complete, so Bash is not
// denied for it — lock-restore.mjs puts a locked test back after the command.
//
// The owning pipeline root is resolved from the TARGET FILE's own directory
// (each git worktree carries its own .claude/), never from the session cwd.
// Otherwise an edit whose file lives in a different worktree than cwd would
// consult the wrong state and — via classifyPath's out-of-root "other" —
// silently bypass the gate. Each Bash write-target is checked against its own
// root, so a single command touching multiple worktrees is gated per target.

import { cli as gcli, cliShort as gcliShort } from "./plugin-root.mjs";
import { bareAgent, agentType, protectedRoots, VENDORED, PLUGIN_NAME } from "./plugin-root.mjs";
import { NODE_MODULES, NODE_CODE, NODE_VALUED, NODE_VALUED_LEGACY } from "./node-options.mjs";
import {
  readHookInput,
  findRoot,
  readState,
  classifyPath,
  isLive,
  STAGE_ALLOWS,
  deny,
  allow,
  permit,
  lockApplies,
  readStateList,
  protectedVersions,
  recordLockAppend,
  APPEND_AGENTS,
} from "./state.mjs";
import { appendOnlyProblems } from "./test-fold.mjs";
import { parsePlan } from "./retire.mjs";
import { rowsFingerprint } from "./spec-rows.mjs";
import { basename, dirname, isAbsolute, resolve, relative, sep, join } from "node:path";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { spawnSync } from "node:child_process";
import { approvalPath, approvalAllows } from "./merge-approved.mjs";
import { stateReadVerdict } from "./state-read.mjs";
import { L } from "./locale.mjs";

// Fix branch-first-guard-hardening (gate round 2): a hook that crashes decides
// nothing, and the call runs. So whatever this hook fails on while reading a
// call — a stack overflow on a line nested thousands deep, a limit below, a
// bug — denies it: what it cannot read it does not let through. A decision
// already made (`deny`/`allow` end the process by throwing) is left alone. The
// reason names the error class only, never the command.
process.on("uncaughtException", (e) => {
  if (process.exitCode !== undefined) return;
  try {
    deny(
      `Blocked: the guard failed while reading this call (${e?.name ?? "error"}) — what it cannot read it does not let through. ` +
        "Split the command into simpler ones, one call each."
    );
  } catch {
    /* deny ends the process: its throw is the decision */
  }
});

// The same rule where this hook knows its own limit: past it, the call is denied.
const MAX_NESTING = 32;
function unreadable(what) {
  deny(
    `Blocked: ${what} — past what this guard reads, so it cannot be shown to stay off development and main or out of ` +
      "the pipeline state. Split the command into simpler ones, one call each."
  );
}

const input = readHookInput();

// ------------------------------------------------ feature pipeline-pl-1-33
// Files only the HOOKS may produce — answer-gate.mjs from what the user
// answered (the spec approval, the merge approvals), unlock-record.mjs from the
// test-owner's edit (the unlocks, and the protected version of each test it
// wrote) — and the log that proves what the lock blocked or restored. No tool
// may write or remove them.
const USER_ONLY = [
  /^\.claude\/state\/unlocks\.json$/,
  /^\.claude\/state\/protected-tests\.json$/,
  /^\.claude\/state\/unlock-history\.jsonl$/,
  // Test-redundancy-reduce AC-17: the append permissions guard-stage grants.
  /^\.claude\/state\/lock-appends\.jsonl$/,
  /^\.claude\/state\/approvals(\/|$)/,
  /^\.claude\/state\/spec-approval\.json$/,
  /^\.claude\/state\/test-lock\.log$/,
  // Fix branch-first-mainline: the user's mainline waiver (answer-gate.mjs),
  // and the copy a running `wf.mjs start` took out of its place.
  /^\.claude\/state\/mainline-waiver\.json($|\.)/,
  // The base of a /hotfix: the item `wf.mjs base-question` asked for, and the user's choice.
  /^\.claude\/state\/base-(asked|choice)\.json($|\.)/,
  // specs-ask-many-questions AC-18: the interview record (the answer hook writes the questions,
  // interview-record.mjs the runs) and the locks that serialize both.
  /^\.claude\/state\/(questions|interview)\.json(\.lock)?$/,
];
// The reason an agent gave before asking to unlock a test: written only by
// `wf.mjs unlock-request`, so the text the user reads on the summary page went
// through its cleaning and length cap.
const REQUESTS_ONLY = /^\.claude\/state\/unlock-requests\.json$/;
// The pipeline state itself. wf.mjs writes it from node (not a tool call), so
// denying tools costs nothing legitimate — and a tool that rewrites it can
// move the stage, drop the test lock or forge a round.
const WF_ONLY = /^\.claude\/state\/current\.json$/;
// The two protected directories, named anywhere in a Bash command: the
// pipeline state (.claude/state) and the heavy queue with its limits file
// (<git-common-dir>/gated-heavy). No list of "commands that write a file" is
// ever complete (`curl -o`, `find -delete`, a glob, a script of its own, a
// variable that holds the path), and neither is a list of ways to get into a
// directory. So there is ONE blunt rule (AC-14.j–m): a command that is not
// made only of plain readers is denied when its text, quotes removed, names
// one of them — the directories it moves into count as text — or when it
// changes directory to a destination that is not a literal path.
const PROTECTED_NAME = /\.claude\/state|gated-heavy/;
// The heavy-queue directory of this machine (<git-common-dir>/gated-heavy/),
// denied to every tool with or without an active item — it is one per
// machine, not per item. Its limits file config.json (AC-54) is written only
// by answer-gate.mjs, from the user's answer to the question `heavy-slot.mjs
// config-question` builds; everything else in it — the queue, the tickets, the
// mutex (fix heavy-queue-hotfix-priority-preempt AC-20) — only by
// heavy-slot.mjs under its mutex: a `preemptBy` or a ticket forged with a tool
// would kill another worktree's step or jump the queue.
const HEAVY_QUEUE_DIR = /(^|\/)gated-heavy\//;
// The limits file inside it: only the reason of the denial is its own.
const HEAVY_CONFIG = /(^|\/)gated-heavy\/config\.json$/;
const READERS = new Set(["cat", "grep", "ls", "head", "tail", "wc", "diff", "stat", "cd"]);
// A destination the shell computes — a variable, a glob, a brace, `-` (the
// previous directory), `~user`: where the command ends up cannot be read.
const NOT_LITERAL = /[$*?[\]{}`]|^-$|^~[^/]/;
// Variables no statement of a Bash command may SET (AC-51.k). Naming one — a
// search, a commit message — is free (AC-51.l).
const HEAVY_SET = new Map([
  // The limits file is found through this variable (the hook tests set it in
  // their own process environment). From a command it would point the queue
  // at a config.json the user never answered for (AC-51).
  [
    "HEAVY_SLOT_DIR",
    "Blocked: this command sets `HEAVY_SLOT_DIR` — it moves the heavy queue and its limits file away from this machine's. " +
      `The limits change only by the user's answer (\`${gcliShort("heavy-slot")} config-question <key> <value>\`); ` +
      "`HEAVY_SLOTS` and the other variables may still tighten them.",
  ],
  // Test seams of the heavy queue: each swaps a piece of the memory limit —
  // the systemd-run that creates the scope, the systemctl that reads it, the
  // cgroup tree it is checked in — for whatever the command names.
  ...["HEAVY_SYSTEMD_RUN", "HEAVY_SYSTEMCTL", "HEAVY_CGROUP_FS", "HEAVY_MEMINFO"].map((name) => [
    name,
    `Blocked: this command sets \`${name}\` — a test seam of the heavy queue that switches off its memory limit. ` +
      `Heavy steps run under the limits of this machine (\`${gcli("heavy-slot")} config\` shows them); only the user changes them.`,
  ]),
]);
// Builtins whose operands are variables they set or export.
const SETTERS = new Set(["export", "declare", "typeset", "readonly", "local", "read"]);
// Shell words that stand before a command without being one: `{ cd x; …; }`,
// `do cd x`, `if cd x`.
const KEYWORDS = new Set(["{", "!", "if", "then", "elif", "else", "do", "while", "until"]);
// Words that run the rest of their line as a command, with the options of
// each that take a separate value. What they wrap is judged as if it stood
// alone.
const WRAPPERS = {
  sudo: ["-u", "-g"],
  env: ["-u"],
  command: [],
  exec: ["-a"],
  nohup: [],
  nice: ["-n"],
  time: [],
  timeout: ["-s", "-k"],
  setsid: [],
  stdbuf: [],
  xargs: ["-I", "-n", "-P", "-L", "-d", "-s", "-E", "-a"],
};
const SHELLS = new Set(["sh", "bash", "zsh", "dash"]);
// specs-ask-many-questions AC-18: interview-record.mjs runs only as the
// SubagentStop hook. A statement that may EXECUTE it is denied, judged on the
// command each statement runs (`judge`, after `unwrap`), its words free of
// quotes (gate round 1: a pattern on the raw line let `env node <it>` through
// and denied `grep -n "x" <it>`). Gate round 2: an allowlist (`recordRun`) —
// readers, `git`, printers and `node` (by what it runs: `nodeRuns`) are known;
// any other command given a word that may be the hook runs it (`taskset`,
// `npx`, `flock`, `find -exec`, `xargs`).
const RECORD = "interview-record.mjs";
// A word that names the hook, so a word the shell builds from it (a variable
// set to it, a loop over it, a substitution that reads it) may be it; its own
// test file is not it.
const RECORD_NAMED = /interview-record(?!\.test\.)/;
// A word that is a path and nothing more: given to `sed`/`awk` it is a file
// they read. A word with any other character is code or a message.
const BARE_PATH = /^[\w./~@+-]*$/;
// Commands that only read or search the words they are given.
const SEARCHERS = new Set([...READERS, "rg", "egrep", "fgrep"]);
// …and `git`: a commit message that names the hook is text.
const TEXT_ONLY = new Set([...SEARCHERS, "git"]);
// Commands that print their words and run none of them — unless what they
// print is run (`fed`: piped on, or read by a substitution).
const PRINTERS = new Set(["echo", "printf"]);
// They read their file operands as data, but their code can run commands
// (`sed 'e …'`, awk's `system`): code that names a file may run it.
const STREAM_EDITORS = new Set(["sed", "awk", "gawk", "mawk"]);
// Statements whose operands are what a variable will hold (`export F=…`,
// `for f in …`, `set -- …`), not words they run.
const BINDERS = new Set([...SETTERS, "for", "select", "case", "set"]);
// interview-minors AC-6: for the main agent, the instructions that carry text —
// `git commit`, `git tag`, `gh pr create`, `echo`, `printf` — do not run the
// words they are given. Naming the hook there is text (a message, a PR body, a
// line printed to any pipe or file), so `recordRun` lets them pass; so does the
// body of a `cat` here-document that is their text, and of their own
// here-document (`cited`, see `judge`).
// Only the naming denial is lifted: every other guard judges the line as before
// (AC-18) — such a body is still read as the script it may become, so a write
// in it stays denied and its words reach every command that runs text (`eval`,
// a substitution used as the command: `fills`). A subagent (agent_type set) is
// judged without this (AC-19).
function carriesText(name, rest) {
  if (PRINTERS.has(name)) return true;
  const verbs = rest.filter((w) => !w.startsWith("-"));
  if (name === "git") return verbs[0] === "commit" || verbs[0] === "tag";
  // A body read from a file (`--body-file`, `-F`) is not text on the line: the
  // file, or the here-document given as `-`, may be the hook.
  const fromFile = rest.some((w) => w === "--body-file" || w.startsWith("--body-file=") || /^-[A-Za-z]*F/.test(w));
  return name === "gh" && verbs[0] === "pr" && verbs[1] === "create" && !fromFile;
}
// The main agent's escape from the interview (AC-15): a subagent never takes it.
const WAIVER = "--no-interview";
// Fix branch-first-guard-hardening (gate round 2): commands that read their
// standard input as data. A here-document or a here-string given to one of
// them runs nothing (`cat > notes.md <<'EOF'`) — unless what it prints is run
// in turn (a pipe, a substitution: `fed`). Any other command may run it as a
// script (a shell, `xargs`, an interpreter, `source /dev/stdin`): there it is
// judged as one. Not `sed`/`awk`: they can run commands.
const DATA_READERS = new Set([
  "cat",
  "tee",
  "git",
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "head",
  "tail",
  "wc",
  "sort",
  "uniq",
  "tr",
  "cut",
  "base64",
  "jq",
  "diff",
  "cmp",
  "read",
  "mapfile",
  "readarray",
  "md5sum",
  "sha1sum",
  "sha256sum",
  "column",
  "fold",
  "nl",
  "rev",
  "tac",
  "od",
  "xxd",
]);
const LONG_VALUED = new Set(["--suffix", "--mode", "--owner", "--group", "--strip-program"]);

// The command a statement really runs: shell keywords, leading `VAR=value`
// assignments, the wrappers above and the queue runner (`heavy-slot.mjs run
// --`) stripped. `found` collects what was stripped and still matters: the
// assignments (`set`), the directory an `env -C <dir>` moves to (`chdir`)
// and whether `xargs` appends operands (`appends`).
function unwrap(argv, found = { set: [], chdir: [] }) {
  let i = 0;
  for (;;) {
    for (; i < argv.length; i++) {
      if (/^[A-Za-z_]\w*\+?=/.test(argv[i])) found.set.push(argv[i]);
      else if (!KEYWORDS.has(argv[i])) break;
    }
    const name = (argv[i] || "").split("/").pop();
    if (Object.hasOwn(WRAPPERS, name)) {
      // `xargs` appends operands the line does not show.
      if (name === "xargs") found.appends = true;
      i++;
      while (i < argv.length && argv[i].startsWith("-")) {
        // `env -C dir`, `-Cdir`, `--chdir dir`, `--chdir=dir`.
        const c = name === "env" ? /^(?:--chdir(?:=(.*))?|-[A-Za-z0]*C(.*))$/s.exec(argv[i]) : null;
        const attached = c ? (c[1] ?? (c[2] || undefined)) : undefined;
        if (c) found.chdir.push(attached ?? argv[i + 1] ?? "");
        i += (c ? attached === undefined : WRAPPERS[name].includes(argv[i])) ? 2 : 1;
      }
      if (name === "timeout") i++; // its duration
    } else if (name === "node" && /(^|\/)heavy-slot\.mjs$/.test(argv[i + 1] || "") && argv[i + 2] === "run") {
      i += argv[i + 3] === "--" ? 4 : 3;
    } else return argv.slice(i);
  }
}

// AC-18: what `node` does with its arguments (`rest`). `files`: what it runs —
// each module option's value, then the script (the first word that is neither
// an option nor an option's value; not under `--check`, which only parses it)
// or, under `--test`, every operand. `code`: the code of `-e`/`-p` — given
// code, node runs no script, and every operand is an argument of the code.
// `stdin`: it runs the program it reads on its input (no script and no code,
// or `-`). Past the script the words are the script's own arguments.
function nodeRuns(rest) {
  const runs = { files: [], code: [], script: null, stdin: false, test: false };
  let check = false;
  let k = 0;
  for (; k < rest.length; k++) {
    const w = rest[k];
    if (w === "--") {
      k++;
      break;
    }
    if (!w.startsWith("-") || w === "-") break;
    const eq = w.indexOf("=");
    const opt = eq === -1 ? w : w.slice(0, eq);
    if (opt === "--test") runs.test = true;
    if (opt === "--check" || opt === "-c") check = true;
    const value = eq !== -1 ? w.slice(eq + 1) : NODE_VALUED.has(opt) || NODE_VALUED_LEGACY.has(opt) ? rest[++k] : undefined;
    if (value === undefined) continue;
    if (NODE_MODULES.has(opt)) runs.files.push(value);
    if (NODE_CODE.has(opt)) runs.code.push(value);
  }
  const operands = rest.slice(k);
  if (runs.test) runs.files.push(...operands);
  else if (runs.code.length) return runs;
  else if (operands.length) {
    runs.script = operands[0];
    if (operands[0] === "-") runs.stdin = !check;
    else if (!check) runs.files.push(operands[0]);
  } else runs.stdin = !check;
  return runs;
}

// AC-18: a glob that may expand to `file` — the last segment of the word, its
// `*`, `?`, `[…]` and `{…}` read as wildcards (the shell expands them, so does
// `node --test`, and `find -exec` fills `{}`), can be that name. A lone `[`
// (the `test` builtin) is no glob.
function globNames(word, file) {
  const wild = /\[[^\]]+\]|\{[^}]*\}|[*?]/;
  const seg = word.slice(word.lastIndexOf("/") + 1);
  if (!wild.test(seg)) return false;
  const pieces = seg.split(new RegExp(wild.source, "g")).map((p) => p.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"));
  return new RegExp(`^${pieces.join(".*")}$`).test(file);
}

// A word the shell fills in when the line runs: a variable, a substitution.
function shellBuilt(word) {
  return /[$`]/.test(word) || computed.has(word);
}

function relTo(root, abs) {
  return relative(root, abs).split(sep).join("/");
}

function denyUserOnly(p) {
  const abs = toAbs(p);
  if (!abs) return;
  // One deny for the whole heavy-queue directory (AC-54 limits, AC-20 queue,
  // tickets and mutex); only the reason differs for the limits file.
  const heavyPath = abs.split(sep).join("/");
  if (HEAVY_QUEUE_DIR.test(heavyPath))
    deny(
      HEAVY_CONFIG.test(heavyPath)
        ? `Blocked: "${p}" holds the heavy-queue limits of this machine — only the user's answer changes it. ` +
            `Show \`${gcli("heavy-slot")} config\`, build the question with \`${gcliShort("heavy-slot")} config-question <key> <value>\` and ask it in the chat.`
        : `Blocked: "${p}" is in the heavy-queue directory of this machine (queue, tickets, mutex) — only heavy-slot.mjs writes there, under its mutex. ` +
            `See the queue with \`${gcli("heavy-slot")} status\`; never edit it by hand.`
    );
  const root = findRoot(dirname(abs));
  const rel = relTo(root, abs);
  if (USER_ONLY.some((re) => re.test(rel)))
    deny(
      `Blocked: "${p}" is written only by the pipeline hooks, from what the user answered (wf.mjs spec-question, ` +
        "wf.mjs merge-question, wf.mjs mainline-question, wf.mjs base-question) or from the test-owner's edit. No tool may write or remove it."
    );
  if (REQUESTS_ONLY.test(rel))
    deny(
      `Blocked: "${p}" holds the unlock requests — only \`${gcli("wf")} unlock-request <file> "<why>"\` writes it.`
    );
  if (WF_ONLY.test(rel))
    deny(
      `Blocked: "${p}" is the pipeline state — only \`${gcli("wf")}\` writes it ` +
        `(stage, round, bail, finish, abandon). Read it with \`${gcliShort("wf")} get\`.`
    );
}

// An unlock counts only in the session that got it (the test-owner's edit,
// recorded by unlock-record.mjs), and only for the test-owner: it lets the
// owner edit the file again without a new request. An entry of another
// session, or with none, opens nothing — and no unlock opens a locked test to
// any other agent (AC-44 "Protected version").
const session = typeof input.session_id === "string" ? input.session_id : "";
function readUnlocks(root) {
  if (!session) return [];
  return readStateList(root, "unlocks.json")
    .filter((u) => u?.session === session)
    .map((u) => u.file);
}

// How a locked test gets unlocked — the tail of every denial.
function howToUnlock(rel) {
  return (
    `To change it, run \`${gcli("wf")} unlock-request ${rel} "<why>"\`, then have the ${agentType("test-owner")} agent ` +
    "edit it with Edit/Write: what it writes becomes the protected version of the file, and your reason goes on the summary page."
  );
}

function request(root, rel) {
  return readStateList(root, "unlock-requests.json").find((r) => r?.file === rel && r?.session === session) ?? null;
}

// Why this locked-test edit is refused; null = it is the test-owner's, with a
// request of this session or an unlock it already made in it (AC-28) —
// allowed without a prompt, in any permission mode.
function refusal(root, rel) {
  if (bareAgent(input.agent_type) !== "test-owner")
    return "only the test-owner agent may edit a locked test — it works from the spec and never sees the implementation";
  if (!session) return "this call carries no session id, so no unlock request can be of its session";
  if (readUnlocks(root).includes(rel)) return null;
  if (!request(root, rel)) return "no unlock request of this session names it";
  return null;
}

// The lock of the tree `root`, or null when it does not apply. A stale item
// goes quiet only in ANOTHER tree (same rule as guard()): in the session's own
// tree, 12 idle hours must not turn the lock off.
function activeLock(root) {
  const state = readState(root);
  if (!lockApplies(state, root, input.cwd)) return null;
  return { state, all: state.testLock.files ?? [] };
}

// Set when the call is the test-owner's edit of a test of the lock: answered
// with an explicit allow, so no permission mode turns it into a prompt.
let ownerEdit = false;
// Set when the call is an append-only edit of a locked test by the implementer
// (AC-17): { root, rel, content, agent }. Recorded and allowed once guard() agrees.
let appendEdit = null;

// What the file holds after this call: the edits applied in sequence to the
// content on disk (Write: its content). null when an edit does not apply.
function contentAfter(abs) {
  const ti = input.tool_input ?? {};
  if (input.tool_name === "Write") return typeof ti.content === "string" ? ti.content : null;
  const edits = input.tool_name === "MultiEdit" ? ti.edits : [ti];
  if (!Array.isArray(edits) || !edits.length) return null;
  let text;
  try {
    text = readFileSync(abs, "utf8");
  } catch {
    return null;
  }
  for (const e of edits) {
    if (typeof e?.old_string !== "string" || typeof e?.new_string !== "string" || !e.old_string || !text.includes(e.old_string)) return null;
    text = e.replace_all ? text.split(e.old_string).join(e.new_string) : text.replace(e.old_string, () => e.new_string);
  }
  return text;
}

// The content an append is measured against: the protected version of the
// file, else its version in the lock's restore reference or snapshot. null =
// unreadable.
function referenceOf(root, state, rel) {
  const version = protectedVersions(root).get(rel);
  if (version) return Buffer.from(version.content, "base64").toString("utf8");
  const ref = state.testLock.restoreRef ?? state.testLock.snapshot;
  if (typeof ref !== "string" || !ref) return null;
  const r = spawnSync("git", ["show", `${ref}:${rel}`], { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
}

// PL-15/16/17: every test file that existed when implementation began is
// read-only to Edit/Write until the docs stage, for every agent but the
// test-owner on a recorded request (unlock-record.mjs records the unlock and
// the version it wrote).
function guardTestLock(p) {
  const abs = toAbs(p);
  if (!abs) return;
  const root = findRoot(dirname(abs));
  const lock = activeLock(root);
  if (!lock) return;
  const { state } = lock;
  const rel = relTo(root, abs);
  if (!lock.all.includes(rel)) return;
  const why = refusal(root, rel);
  if (!why) {
    ownerEdit = true;
    return;
  }
  // Test-redundancy-reduce AC-17: the implementer may still ADD to a locked
  // test (or a harness): the resulting content must be the reference plus
  // inserted lines, nothing else.
  if (APPEND_AGENTS.has(bareAgent(input.agent_type)) && ["Edit", "MultiEdit", "Write"].includes(input.tool_name)) {
    const next = contentAfter(abs);
    const problems =
      next === null
        ? ["not parseable: the edit does not apply to the file's content"]
        : appendOnlyProblems(referenceOf(root, state, rel), next, rel);
    if (!problems.length) {
      appendEdit = { root, rel, content: next, agent: bareAgent(input.agent_type) };
      return;
    }
    logBlocked(root, rel, state.stage);
    deny(
      `Blocked: "${rel}" is a locked test — only an append-only edit is allowed during '${state.stage}', and this one is not: ${problems[0]}. ` +
        howToUnlock(rel)
    );
  }
  logBlocked(root, rel, state.stage);
  deny(
    `Blocked: "${rel}" is a locked test — tests are read-only during '${state.stage}', and ${why}. ` +
      howToUnlock(rel) +
      " New test files may still be created."
  );
}

// The proof of a blocked locked-test attempt, read by the summary page.
function logBlocked(root, rel, stage) {
  try {
    mkdirSync(join(root, ".claude", "state"), { recursive: true });
    appendFileSync(
      join(root, ".claude", "state", "test-lock.log"),
      JSON.stringify({ file: rel, at: new Date().toISOString(), tool: input.tool_name, stage }) + "\n"
    );
  } catch {
    /* logging never decides the outcome */
  }
}

// PL-9: during `tests`, a NEW source file may be created as a stub — the
// marker, NotImplemented, and no logic — so tests compile and fail for the
// right reason.
function isStub(content) {
  const c = String(content ?? "");
  return (
    c.includes("@pipeline-stub") &&
    /NotImplemented/.test(c) &&
    !/\b(if|for|while|switch)\s*\(|\bawait\s|\.map\(|\.filter\(|\.reduce\(|\breturn\b/.test(c)
  );
}

// PL-27: merging an item branch needs the user's approval of its exact HEAD
// (the answer to the merge question, recorded by answer-gate.mjs) and a page
// decision that allows it; agents never move development or main
// by any other route (push, pull, reset, update-ref, branch -f, fetch into it).
function git(cwd, args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}
const PROTECTED = new Set(["development", "main", "origin/development", "origin/main"]);
const MAINLINE = /^(refs\/heads\/)?(development|main)$/;
const isDir = (d) => {
  try {
    return statSync(d).isDirectory();
  } catch {
    return false;
  }
};

// git's global options, as git(1) and git.c read them (fix
// branch-first-guard-hardening, gate round 2: the table is git's, checked
// option by option). Options are exact words — git does not abbreviate them —
// and each valued one also has an attached `--opt=value` form, one word.
// These take the NEXT word as their value (`-C` is read on its own):
const GIT_VALUED = ["-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--attr-source", "--shallow-file", "--super-prefix"];
// git's global flags, which take no value.
const GIT_FLAGS = new Set([
  "-p",
  "--paginate",
  "-P",
  "--no-pager",
  "--bare",
  "--no-replace-objects",
  "--no-lazy-fetch",
  "--no-optional-locks",
  "--no-advice",
  "--literal-pathspecs",
  "--no-literal-pathspecs",
  "--glob-pathspecs",
  "--noglob-pathspecs",
  "--icase-pathspecs",
]);
// Words that end git's option parsing with no subcommand to judge: help and
// version (`git --help commit` shows a page), and the ones that print a path
// or a list and exit (`--exec-path` bare; with `=value` it sets the path).
const GIT_ENDS = /^(?:-h|--help|-v|--version|--exec-path|--html-path|--man-path|--info-path|--list-cmds=.*)$/s;
// How many readings of one git line this hook follows (each unknown global
// option doubles them); past it, the line is unreadable.
const GIT_READINGS = 64;
// git verbs that only read: run in a directory the shell computes (`git -C
// "$PWD" status`), they move nothing and commit nothing — unless asked to
// write a file (`--output`, abbreviated too).
const GIT_READS = new Set([
  "status",
  "log",
  "show",
  "diff",
  "rev-parse",
  "ls-files",
  "ls-tree",
  "cat-file",
  "blame",
  "describe",
  "shortlog",
  "rev-list",
  "for-each-ref",
  "show-ref",
  "merge-base",
  "name-rev",
  "version",
]);
const readsOnly = (sub, rest) => GIT_READS.has(sub) && !rest.some((t) => t.startsWith("--ou"));

// A word the shell computes when the line runs: a variable, a glob or brace,
// a substitution.
const shellComputed = (word) => NOT_LITERAL.test(word) || computed.has(word);

// git's global options come BEFORE the subcommand: `git -C <dir> -c k=v merge`
// used to read `-C` as the subcommand and let everything through. `-C` also
// names the repository the command acts on, so the branch checks run there.
// Fix branch-first-guard-hardening (gate round 1): `-C ~/x` is the shell's
// `$HOME/x`; a `-C` value the shell computes (`$T`, `"$PWD"`, `$(…)`) cannot be
// read, and is returned as `blindDir` for the caller to deny like a blind
// `cd`; `-C ""` stays where it is.
// Fix branch-first-guard-hardening (gate round 2): a global option this hook
// does not know may take a value or not (another git may add one, as
// `--attr-source <tree>` and `--shallow-file <file>` were): BOTH readings are
// returned — the word after it as the option's value, and as the next word —
// and every one is judged. Guessing one reading from the word that follows let
// `--shallow-file stash commit` read as `stash`, and a known flag missing from
// the table (`--no-literal-pathspecs`) swallow the `-C` after it.
export function gitParses(argv, cwd) {
  const parses = [];
  let readings = 0;
  const walk = (i, dir, blindDir) => {
    if (++readings > GIT_READINGS) unreadable("a git command with more unknown global options than this guard follows");
    while (i < argv.length) {
      const t = argv[i];
      const next = argv[i + 1];
      if (t === "-C" && next !== undefined) {
        if (shellComputed(next)) blindDir ??= next;
        else dir = resolve(dir, next.replace(/^~(?=\/|$)/, homedir()));
        i += 2;
      } else if (GIT_VALUED.includes(t)) i += 2;
      else if (GIT_ENDS.test(t)) break;
      else if (t.startsWith("-") && !t.includes("=") && !GIT_FLAGS.has(t) && next !== undefined) {
        walk(i + 2, dir, blindDir); // the unknown option takes the next word
        i += 1; // or it does not
      } else if (t.startsWith("-")) i += 1; // --git-dir=x, --no-pager, -p, --bare, …
      else break;
    }
    parses.push({ dir, sub: argv[i], rest: argv.slice(i + 1), blindDir });
  };
  walk(0, cwd, null);
  return parses;
}

// The reading where every unknown option is a flag (pushed last).
export function parseGit(argv, cwd) {
  return gitParses(argv, cwd).at(-1);
}

// Options whose VALUE is a separate token: that value is not a branch/path.
function operandsOf(rest, valued) {
  const out = [];
  for (let i = 0; i < rest.length; i++) {
    const t = rest[i];
    if (t === "--") {
      out.push(...rest.slice(i + 1));
      break;
    }
    if (valued.includes(t)) {
      i++;
      continue;
    }
    if (!t.startsWith("-")) out.push(t);
  }
  return out;
}

function denyMainline(what) {
  deny(`Blocked: ${what} moves development or main — that is the user's step. Merges go through the merge question (wf.mjs merge-question) + merge-approved.mjs; pushing is the user's own.`);
}

// Fix branch-first-mainline AC-4: the git commands that make commits on the
// branch checked out — `commit` (`--amend` too), `cherry-pick`, `revert`,
// `am`, `rebase` (`--continue`/`--skip` too) and `merge --squash`. Leaving a
// sequence half-done (`--abort`, `--quit`) or only showing it commits nothing.
const NO_COMMIT = ["--abort", "--quit", "--show-current-patch", "--edit-todo"];
// Fix branch-first-guard-hardening (gate round 1): a verb the shell computes
// (`git $V`, `git $(…)`) may be any of them.
function commits(sub, rest) {
  if (sub === "commit" || shellComputed(sub)) return true;
  if (["cherry-pick", "revert", "am", "rebase"].includes(sub)) return !rest.some((t) => NO_COMMIT.includes(t) || t.startsWith("--show-current-patch="));
  if (sub === "merge") return rest.includes("--squash");
  return false;
}

// AC-4: an item that started on its own branch (`startBranch`) and has no
// mainline waiver commits there, never on development/main: the tree the
// command acts on (`-C`, `cd … &&`) is read — the mainline branch it may be
// on (`mainline()`, null = none) and its item. No item, an item that is done,
// a legacy item (no `startBranch`) or a waived one: nothing changes.
// Fix branch-first-guard-hardening: during a rebase that started on the
// mainline (`rebasing()`) the way out is `git rebase --abort`; and the denial
// names the one route to work on development/main — a NEW item started there
// on the user's answer (`wf.mjs mainline-question`) — without echoing the
// command line (a commit message stays out of the reason).
function guardItemCommit(root, sub, rest, mainline, rebasing) {
  if (!commits(sub, rest)) return;
  const state = readState(root);
  if (!state || state.stage === "done" || !state.startBranch || state.mainlineWaived) return;
  const on = mainline();
  if (!on) return;
  const rebase = rebasing() === on;
  deny(
    `Blocked: \`git ${sub}\` may commit on ${on} — ` +
      (rebase
        ? `a rebase in progress in this tree started on ${on}, and finishing it moves ${on}. Run \`git rebase --abort\` to leave it. `
        : "the tree is on it, or a move in this command line may leave it there before the commit runs (every move counts: the shell may skip " +
          "the next one, git may refuse it; with a loop, a function, a trap, a pipe or a `&` a later move may run first). ") +
      `Item "${state.item ?? state.slug}" of this tree started on ${state.startBranch} and has no mainline waiver — its ` +
      `commits go on its own branch. Go back to the item's worktree (or run \`git switch ${state.startBranch}\` as a command ` +
      `of its own) and commit there; it reaches ${on} only through the merge question ` +
      `(\`${gcliShort("wf")} merge-question\`) + \`${gcli("merge-approved")} <branch>\`. ` +
      `To work directly on ${MAYBE}, the user asks for it and a new item starts there: in a tree on that branch with no ` +
      `active item, ask the question \`${gcli("wf")} mainline-question <slug>\` prints, then \`${gcliShort("wf")} start <slug>\` — ` +
      "the current item does not change."
  );
}

// The command line is judged before it runs, and where a move leaves the tree
// cannot be predicted: the shell skips statements (`&&`, `||`), git refuses
// moves (a branch checked out in another worktree, a bad start point) and
// reads names this hook does not (`@{-01}`, `@{u}`, an abbreviated option).
// So it fails closed: each tree (by root) keeps the mainline branches any move
// of the line may leave it on, and no later move takes one away; the branch
// on disk stays possible too. A `( … )` group does not undo a move — it is on
// disk, not in the shell. MAYBE is a branch this hook cannot name.
const MAYBE = "development or main";
const mayLeave = new Map();
// Words the shell fills in only when the line runs: a command substitution
// (`_` stands in its place here), and the operands `xargs` appends —
// `appended` is set for each git statement judged, true under `xargs`.
const computed = new Set();
let appended = false;
// Fix branch-first-guard-hardening (gate round 1): the order in which the
// statements of a line run is their written order only for `&&`, `;`, `||`
// and `( … )`. A loop runs its body again after a move written later in it, a
// function or a `trap` runs where it is called (or when the shell exits), and a
// pipe, a `&`, a process substitution or a `coproc` run beside the rest. When
// the line holds any of them (`unordered`), it is judged twice: the second time
// every committing verb sees every move of the whole line.
let unordered = false;
// Words before a command that make the line run out of written order:
// `for`/`select`/`while`/`until` loops, `function f { … }`, `coproc`.
const ORDERLESS = new Set(["for", "select", "while", "until", "function", "coproc"]);

// A branch name given to a move: development or main by name, MAYBE when the
// name is not literal — `-` and `@{…}` (a previous branch, an upstream), a
// variable, a glob or brace, a substitution — or is MAYBE already (a move
// that cannot name its branch), and null for any other branch.
function mainlineName(name) {
  if (name === MAYBE || NOT_LITERAL.test(name) || computed.has(name)) return MAYBE;
  return /^(?:refs\/heads\/)?(development|main)$/.exec(name)?.[1] ?? null;
}

// The branches a `git switch`/`git checkout` may leave the tree on: the new
// branch of a create (its start point is no move); none for a path checkout
// (`<rev> -- <paths>`, `--patch`) or a detach (`-d`, `--detach`); MAYBE for
// `--track` (the branch is named after the remote's); otherwise every word
// that may be the branch — each operand (`HEAD` stays, and is no mainline),
// and the value of each `--option=value` (git reads `--cre=main` as
// `--create=main`).
// Fix branch-first-guard-hardening (gate round 1): git reads each option in
// turn and the last one wins — `-c fix-y -c main` creates main, and a later
// `--no-detach`, `--no-patch`, `--no-create`, `--no-force-create` or
// `--no-orphan` (abbreviated too: `--no-det`) cancels the flag. So every
// create counts, and when any of those flags is negated none of them is
// trusted: every word that may be the branch counts.
const TRUSTED = ["detach", "patch", "create", "force-create", "orphan"];
const negates = (t) => t.startsWith("--no-") && TRUSTED.some((f) => f.startsWith(t.slice(5)));
function switchNames(sub, rest) {
  const dd = rest.indexOf("--");
  const opts = dd === -1 ? rest : rest.slice(0, dd);
  const words = sub === "switch" ? rest : opts;
  const everyWord = () => words.flatMap((t) => (t === "-" || !t.startsWith("-") ? [t] : (/^--[^=]+=(.*)$/s.exec(t)?.slice(1) ?? [])));
  if (opts.some(negates)) return everyWord();
  const creates = sub === "switch" ? "cC" : "bB";
  const created = [];
  for (let i = 0; i < opts.length; i++) {
    const long = /^--(?:create|force-create|orphan)(?:=(.*))?$/s.exec(opts[i]);
    if (long) created.push(long[1] ?? opts[i + 1] ?? "");
    // A short cluster (`-qb x`, `-qcfix-y`): the create letter takes the rest
    // of the cluster, or the next word.
    const at = /^-[^-]/.test(opts[i]) ? [...opts[i].slice(1)].findIndex((c) => creates.includes(c)) : -1;
    if (at !== -1) created.push(opts[i].slice(at + 2) || (opts[i + 1] ?? ""));
  }
  if (created.length) return created;
  const has = (short, long) => opts.some((t) => short.test(t) || t === long);
  if (sub === "checkout" && ((dd !== -1 && dd < rest.length - 1) || has(/^-[^-]*p/, "--patch"))) return [];
  if (has(/^-[^-]*d/, "--detach")) return [];
  if (opts.some((t) => /^-[^-]*t/.test(t) || (t.startsWith("--t") && "--track".startsWith(t.split("=")[0])))) return [MAYBE];
  return everyWord();
}

// The branches a git statement may leave its tree on. Besides `switch` and
// `checkout`: `rebase [<upstream>] <branch>` (`--root <branch>`) checks
// <branch> out and commits there; `symbolic-ref <ref> <target>` points HEAD —
// or a branch, an alias — at <target>; `stash branch <name>` checks <name>
// out. Under `xargs`, operands come only when it runs. A verb the shell
// computes (`git $S development`) may be any of these, to any branch.
const MOVERS = new Set(["switch", "checkout", "rebase", "symbolic-ref", "stash"]);
function movesOf(sub, rest) {
  if (shellComputed(sub) || (appended && MOVERS.has(sub))) return [MAYBE];
  if (sub === "switch" || sub === "checkout") return switchNames(sub, rest);
  if (sub === "rebase") return operandsOf(rest, ["--onto", "-s", "--strategy", "-X", "--strategy-option", "-x", "--exec", "-C"]).slice(rest.includes("--root") ? 0 : 1);
  if (sub === "symbolic-ref") return operandsOf(rest, ["-m"]).slice(1);
  if (sub === "stash" && rest[0] === "branch") return rest.slice(1, 2);
  return [];
}

// Fix branch-first-guard-hardening AC-3: a rebase in progress detaches HEAD,
// so the branch on disk no longer says where `--continue` (or any committing
// verb) ends. The branch it started on is `head-name` in `rebase-merge` or
// `rebase-apply`, in the git dir of the tree `cwd` is in (a linked worktree
// has its own: `rev-parse --git-path`). Returns the mainline branch that
// rebase started on — MAYBE when a `head-name` is missing, empty or
// unreadable (fail closed) — or null: no rebase, or one started elsewhere
// (`detached HEAD`, another branch, any other content). A `rebase-apply` that
// holds `applying` is a `git am`: it keeps the branch checked out, and writes
// no `head-name`, so the branch on disk answers for it.
function rebaseMainline(cwd) {
  const paths = git(cwd, ["rev-parse", "--git-path", "rebase-merge", "--git-path", "rebase-apply"]);
  if (!paths) return null;
  const found = [];
  for (const p of paths.split("\n")) {
    const d = resolve(cwd, p);
    if (!isDir(d) || (basename(d) === "rebase-apply" && existsSync(join(d, "applying")))) continue;
    let head = "";
    try {
      head = readFileSync(join(d, "head-name"), "utf8").replace(/\r?\n$/, "");
    } catch {
      /* missing or unreadable: as empty */
    }
    found.push(head === "" ? MAYBE : (/^refs\/heads\/(development|main)$/.exec(head)?.[1] ?? null));
  }
  // Either directory on the mainline counts; a named branch before MAYBE.
  return found.find((on) => on && on !== MAYBE) ?? found.find(Boolean) ?? null;
}

// Fix branch-first-guard-hardening (gate round 1): the directory git really
// runs in, for a target named by `-C`: a directory the line creates before it
// (`mkdir -p d && git -C d commit`) is in the tree of its nearest existing
// parent, and a symlink is the tree it points into — so moves made through a
// link and commits made without it are kept for the same tree.
function realExisting(d) {
  while (!isDir(d) && dirname(d) !== d) d = dirname(d);
  try {
    return realpathSync(d);
  } catch {
    return d;
  }
}

// Every reading of the git line is judged (`gitParses`). `elsewhere`: the
// statement is judged in a directory the shell may run it in besides where it
// is written (a function, a trap or a loop body — `everywhere` below): there
// only its moves and its commits count.
function guardGit(argv, baseCwd, elsewhere = false) {
  for (const parse of gitParses(argv, baseCwd)) guardParse(parse, elsewhere);
}

function guardParse({ dir, sub, rest }, elsewhere) {
  if (!sub) return;
  const cwd = realExisting(dir);
  const root = findRoot(cwd);
  if (!mayLeave.has(root)) mayLeave.set(root, new Set());
  const may = mayLeave.get(root);
  for (const name of movesOf(sub, rest)) {
    const on = mainlineName(name);
    if (on) may.add(on);
  }
  // The mainline branch a rebase in progress in the target tree started on
  // (read once per statement, only when asked).
  let rebase;
  const rebasing = () => (rebase === undefined ? (rebase = rebaseMainline(cwd)) : rebase);
  // The mainline branch the statement may run on — the disk's first, then
  // the rebase in progress, then the line's moves — or null. Not `rev-parse
  // --abbrev-ref HEAD`: a tag named `development` turns it into
  // `heads/development`, and every mainline check below would pass.
  const mainline = () => {
    const disk = git(cwd, ["branch", "--show-current"]);
    return ["development", "main"].includes(disk) ? disk : (rebasing() ?? [...may][0] ?? null);
  };
  guardItemCommit(root, sub, rest, mainline, rebasing);
  if (elsewhere) return;
  if (sub === "merge") {
    if (rest.some((t) => ["--abort", "--continue", "--quit"].includes(t))) return;
    const cur = mainline();
    if (!cur) return;
    // Not `-S`: its key id is only ever attached (`-S<keyid>`), so the next
    // token is a branch — treating it as a value let `git merge -S <b>` through.
    const valued = ["-m", "-X", "-s", "-F", "--strategy", "--strategy-option", "--file", "--into-name"];
    // A bare `-` is git's shorthand for the previous branch (`@{-1}`), not an
    // option: mapped before the walk, so a `-` consumed as an option value
    // (`-m -`) stays a value and any other `-` is checked like any operand.
    const operands = operandsOf(rest.map((t) => (t === "-" ? "@{-1}" : t)), valued);
    for (const branch of operands) {
      if (PROTECTED.has(branch)) continue;
      // A same-named tag (or `refs/<name>`) wins git's lookup: `git merge
      // <branch>` would merge that commit, whatever sha the approval pins.
      // merge-approved.mjs merges `refs/heads/<branch>`.
      const head = git(cwd, ["rev-parse", "--verify", "-q", `refs/heads/${branch}^{commit}`]);
      if (head && git(cwd, ["rev-parse", "--verify", "-q", `${branch}^{commit}`]) !== head)
        deny(
          `Blocked: "${branch}" also names another ref (a tag?), so \`git merge ${branch}\` would not merge the branch the user approved. ` +
            `Run \`${gcli("merge-approved")} ${branch}\` — it merges refs/heads/${branch}.`
        );
      let approval = null;
      try {
        const file = approvalPath(cwd, branch);
        approval = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
      } catch {
        approval = null;
      }
      // The user approved a merge into one base (merge-question names it): not into another one.
      if (approval && head && approval.sha === head && typeof approval.base === "string" && cur !== MAYBE && approval.base !== cur)
        deny(
          `Blocked: the user approved merging "${branch}" into ${approval.base}, not ${cur}. ` +
            `Check out ${approval.base} in the main checkout and run \`${gcli("merge-approved")} ${branch}\`.`
        );
      if (!approval || !head || approval.sha !== head)
        deny(
          `Blocked: merging "${branch}" into ${cur} needs the user's approval of its current HEAD. ` +
            `The user reviews the summary page and answers the merge question (\`${gcli("wf")} merge-question ${branch}\`); ` +
            `then run \`${gcli("merge-approved")} ${branch}\`.` +
            (approval ? " (The branch moved since it was approved.)" : "")
        );
      // User decision (gate round 2): a plain `git merge` stays allowed, but it
      // must not skip the page's verdict. The decision recorded with the
      // approval must allow it, or the user overrode; none recorded = refused.
      const allows = approvalAllows(approval, approval.decision ?? null);
      if (!allows.ok)
        deny(
          `Blocked: the summary page ${allows.why === "unavailable" ? "decision was unavailable when" : `decided ${approval.decision} when`} ` +
            `the user approved "${branch}". Merging needs a decision of MERGE / MERGE WITH CONDITIONS, or ` +
            'the answer "Merge anyway" to the merge question.'
        );
    }
  }
  if (sub === "push") {
    if (rest.some((t) => t === "--all" || t === "--mirror"))
      deny("Blocked: pushing is the user's step — agents never push development or main.");
    const refspecs = operandsOf(rest, ["-o", "--push-option", "--repo", "--receive-pack", "--exec"]).slice(1);
    const targets = refspecs.map((r) => r.replace(/^\+/, "").split(":").pop());
    const bare = refspecs.length === 0 || refspecs.every((r) => r === "HEAD");
    if (targets.some((t) => MAINLINE.test(t)) || (bare && mainline()))
      deny("Blocked: pushing development or main is the user's own step — agents never push them.");
  }
  if (sub === "pull" && mainline()) denyMainline(`\`git pull\` on ${mainline()}`);
  if (sub === "reset" && mainline()) {
    // Unstaging paths is harmless; moving the branch (a commit operand, or a
    // mode flag) is not.
    const dd = rest.indexOf("--");
    const before = operandsOf(dd === -1 ? rest : rest.slice(0, dd), []);
    const moves =
      rest.some((t) => ["--hard", "--soft", "--mixed", "--merge", "--keep"].includes(t)) ||
      before.some((t) => !existsSync(resolve(dir, t)));
    if (moves) denyMainline(`\`git reset\` on ${mainline()}`);
  }
  if (sub === "update-ref") {
    const ops = operandsOf(rest, ["-m"]);
    if (ops.some((t) => MAINLINE.test(t) && t.startsWith("refs/heads/"))) denyMainline("`git update-ref`");
  }
  if (sub === "branch") {
    const forcing = rest.some((t) => ["-f", "--force", "-M", "-C", "-D", "-d", "--delete", "-m", "--move"].includes(t));
    if (forcing && operandsOf(rest, []).some((t) => MAINLINE.test(t))) denyMainline("`git branch` with that flag");
  }
  if (sub === "checkout" || sub === "switch") {
    const i = rest.findIndex((t) => ["-B", "-C", "--force-create"].includes(t));
    if (i !== -1 && MAINLINE.test(rest[i + 1] ?? "")) denyMainline(`\`git ${sub} ${rest[i]}\``);
  }
  if (sub === "fetch") {
    const refspecs = operandsOf(rest, ["--depth", "--upload-pack", "-j", "--jobs"]).slice(1);
    if (refspecs.some((r) => r.includes(":") && MAINLINE.test(r.replace(/^\+/, "").split(":").pop())))
      denyMainline("`git fetch` into development or main");
  }
}

// Every denial names the command that lifts it. A deny with no stated escape
// route leaves the model retrying path variants until the turn dies.
const guidance = {
  specs:
    `You are in the SPECS stage: only docs/** is writable. Finish the spec doc and resolve open questions, then run \`${gcli("wf")} stage tests\` to unlock test files.`,
  tests:
    `You are in the TESTS stage: docs/** and test files are writable. Write the failing tests first, then run \`${gcli("wf")} stage implementation\` to unlock source. Do not skip ahead — the failing test is what the gate is for.`,
};

// retire-lane AC-12: what a /retire item may write. Never code (class `src`), never a file of class
// `other` but the harness registry, and in `tests` only the test files the approved plan cites —
// plus a NEW file only when it is the support file of a `harness` line. Returns the reason, or null.
// The plan is read as `parsePlan` reads it (through `###` subheadings), and only while it is the one
// the user approved (the rows fingerprint recorded by `stage tests`): a line's file — and a `harness`
// line's support file — is cited; a path quoted anywhere else on the line is not.
function retireDenial(root, state, abs, cls, via) {
  const rel = relative(root, abs).split(sep).join("/");
  if (cls === "src") return "a /retire does not change code: no file of class `src`, at any stage";
  if (cls === "other" && rel !== ".claude/test-harness.json" && !via)
    return "a /retire does not change code: of class `other` only `.claude/test-harness.json` is written";
  if (cls !== "test" || state.stage !== "tests" || via) return null;
  let doc = "";
  try {
    doc = readFileSync(join(root, state.artifacts?.doc ?? ""), "utf8");
  } catch {
    doc = "";
  }
  const approved = state.specApproved?.fingerprint;
  if (!approved || rowsFingerprint(doc) !== approved)
    return `${rel} outside the approved plan: the plan changed after approval ('## ${L("heading.specs")}' / '## ${L("heading.rules")}' are not the approved ones) — put the approved lines back`;
  const cited = new Set();
  const harnesses = new Set();
  for (const e of parsePlan(doc).entries) {
    cited.add(e.file);
    if (e.action === "harness" && e.harness) {
      cited.add(e.harness);
      harnesses.add(e.harness);
    }
  }
  if (existsSync(abs)) return cited.has(rel) ? null : `${rel} outside the approved plan: the /retire plan does not cite this test file`;
  return harnesses.has(rel) ? null : `${rel} outside the approved plan: a new file is only allowed as the harness of a \`harness\` line of the plan`;
}

// Absolute form of a target path, resolved against the session cwd when relative.
function toAbs(p) {
  if (!p) return undefined;
  return isAbsolute(p) ? p : resolve(input.cwd || ".", p);
}

// Gate one write target: find the pipeline root that owns it (walk up from the
// file's directory), read THAT root's state, and deny if its stage locks this
// class of file. No active item for that root -> unrestricted.
function guard(p, via) {
  const abs = toAbs(p);
  const root = abs ? findRoot(dirname(abs)) : findRoot(input.cwd);
  const state = readState(root);
  if (!state || !state.stage) return;

  const sessionRoot = findRoot(input.cwd);
  const foreign = root !== sessionRoot;

  // A dead item in ANOTHER tree must never gate this session: that is what
  // denied the validator's repo-wide sweeps from an abandoned worktree. In the
  // session's OWN tree a stale item keeps gating — the stage order is the
  // point of this hook, and silently dropping it would let source be written
  // during `specs`. Say it is stale instead, and name the way out.
  // FRESHNESS only — never session identity. Every foreign worktree belongs to
  // another session by definition, so comparing sessions here would disarm the
  // cross-tree gate entirely and let source be written into another worktree
  // mid-`specs`. Only a genuinely dead (stale/legacy) foreign item goes quiet.
  const fresh = (s) => isLive({ ...s, session: undefined });
  if (foreign && !fresh(state)) return;
  const stale = !fresh(state);

  const allowed = STAGE_ALLOWS[state.stage] ?? STAGE_ALLOWS.done;
  const cls = classifyPath(root, abs);
  if (state.type === "retire") {
    const why = retireDenial(root, state, abs, cls, via);
    if (why) deny(`Blocked: ${why}${via ? ` (via ${via})` : ""}. [state: ${root}/.claude/state/current.json]`);
  }
  if (allowed.has(cls)) return;
  // PL-9: a brand-new stub, written whole by the Write tool, during `tests`.
  if (
    state.stage === "tests" &&
    cls === "src" &&
    !via &&
    input.tool_name === "Write" &&
    !existsSync(abs) &&
    isStub(input.tool_input?.content)
  )
    return;

  // A denial from another worktree must not print advice about THIS session's
  // stage — the model would run `wf.mjs stage <next>` in its own tree, mutate
  // the wrong root, and retry path variants forever.
  const advice = foreign
    ? `That path belongs to another worktree (${root}), whose item "${state.item}" is at '${state.stage}'. Your own item is unaffected: write inside your own tree, or leave that file alone.`
    : stale
      ? `This item has not been touched in over 12h. Revive it with \`${gcli("wf")} stage <next>\`, or close it with \`${gcli("wf")} abandon\` (needs user approval).`
      : guidance[state.stage] ||
        `Advance the pipeline stage with \`${gcli("wf")} stage <next>\` first.`;

  deny(
    `Blocked: '${cls}' file "${p}" cannot be written during the '${state.stage}' stage of "${state.item}"${via ? ` (via ${via})` : ""}. ` +
      `[state: ${root}/.claude/state/current.json] ` +
      advice +
      (via
        ? " This command was read as writing that path. Quoting the path does NOT lift the gate — if the command truly writes nothing, restructure it so no write operator names that path."
        : "")
  );
}

// Split a command into statements of tokens, quote-aware.
//
// Deleting quoted runs (the previous approach) deleted the write TARGET along
// with them: `echo hi > "src/x.ts"` became invisible and the gate allowed it.
// Quotes must be removed from a token's text while the token itself survives.
// Redirects are recognised on the operator, so `->` / `=>` inside a word stay
// ordinary characters and a read-only `grep 'a -> src/x.ts'` is not a write.
const GROUP_OPEN = [];
const GROUP_CLOSE = [];
function scan(cmd) {
  const statements = [];
  let toks = [];
  let text = "";
  let started = false; // token exists even if it is the empty string ("")
  // No part of the word is quoted or escaped: only such a word of digits
  // (`2>`) or `{name}` names a file descriptor before a redirection.
  let plain = true;
  let redirectNext = false;
  // The word an input redirect reads (`<file`, `<&3`: "file"; `<<WORD`:
  // "heredoc"; `<<<word`: "herestring"): not an argument of the command, and
  // not a write.
  let inputNext = false;
  // The word of a `>&`: a descriptor (`2>&1`, `>&-`) or, any other word, a
  // file.
  let dupNext = false;
  let quote = null;

  // The flag marks EXACTLY the next token pushed. An earlier version carried a
  // second `pendingRedirect` latch that was only cleared on a push, so `2>`
  // (which clears its fd text without pushing) left the flag armed across the
  // rest of the statement: in `cmd 2>&1 | tee src/x.ts`, `tee` was eaten as a
  // redirect target, vanished from argv, and the write went ungated.
  const endToken = () => {
    if (!started) return;
    toks.push({ text, redirect: redirectNext });
    redirectNext = false;
    toks[toks.length - 1].input = inputNext;
    inputNext = false;
    toks[toks.length - 1].dup = dupNext;
    dupNext = false;
    text = "";
    started = false;
    plain = true;
  };
  const endStatement = () => {
    endToken();
    if (toks.length) statements.push(toks);
    toks = [];
    redirectNext = false;
    inputNext = false;
    dupNext = false;
  };
  // A redirection operator starts: the word before it ends, unless it is the
  // descriptor the operator redirects. Fix branch-first-guard-hardening (gate
  // round 2): a quoted empty word is a word — `git -C ""</dev/null switch …`
  // keeps its `""`.
  const operator = () => {
    if (started && plain && /^(?:\d+|\{[A-Za-z_]\w*\})$/.test(text)) {
      text = "";
      started = false;
    } else endToken();
  };

  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (quote) {
      if (c === quote) quote = null;
      // Fix branch-first-guard-hardening (gate round 1): inside double quotes
      // a backslash escapes `"`, `\`, `$` and a backtick — `"\""` is one
      // quote, not the end of the string, so what follows it is not hidden
      // inside a quote. (Line continuations are gone already: `unfold`.)
      else if (quote === '"' && c === "\\" && '"\\$`'.includes(cmd[i + 1] ?? "x")) {
        text += cmd[++i];
        started = true;
      } else {
        text += c;
        started = true;
      }
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      started = true; // `> ""` is still a (bogus) target, not a missing one
      plain = false;
      continue;
    }
    if (c === "\\" && i + 1 < cmd.length) {
      text += cmd[++i];
      started = true;
      plain = false;
      continue;
    }
    // Comments are gone already (`unfold`): a `#` here is a character.
    // `&>file` and `&>>file` send stdout and stderr to the file.
    if (c === "&" && cmd[i + 1] === ">") {
      endToken();
      i += cmd[i + 2] === ">" ? 2 : 1;
      redirectNext = true;
      continue;
    }
    if (c === ";" || c === "\n" || c === "|" || c === "&") {
      // A pipe (`|`, `|&`) runs its statements side by side, and a `&` sends
      // one to the background — not `&&`/`||`, which run in order (the `&` of
      // a redirection never gets here: `>&`, `<&` and `&>` are read with
      // their operator). The line no longer runs in written order; a pipe
      // also feeds what a statement prints to the next one (`piped`).
      const doubled = (c === "&" || c === "|") && cmd[i + 1] === c;
      if (doubled) i++;
      else if (c === "|" || c === "&") {
        statements.unordered = true;
        if (c === "|") statements.piped = true;
        if (c === "|" && cmd[i + 1] === "&") i++;
      }
      endStatement();
      continue;
    }
    // `( … )` groups statements in a subshell (AC-14.l): what is inside is
    // judged statement by statement, and a `cd` there ends with the group.
    if (c === "(" || c === ")") {
      endStatement();
      statements.push(c === "(" ? GROUP_OPEN : GROUP_CLOSE);
      continue;
    }
    if (/\s/.test(c)) {
      endToken();
      continue;
    }
    // Fix branch-first-guard-hardening (gate round 1): an input redirect is
    // an operator, glued to a word or not — `git</dev/null switch development`
    // runs `git switch development`. Its word is no argument (`<<-`, `<&`,
    // `<>` included). Round 2: the word of a here-document (`<<`, `<<-`; its
    // body is cut out already) and of a here-string (`<<<`) is what the
    // command reads on its standard input — judged where the command is known.
    if (c === "<") {
      operator();
      if (cmd[i + 1] === "<" && cmd[i + 2] === "<") {
        i += 2;
        inputNext = "herestring";
      } else if (cmd[i + 1] === "<") {
        i += cmd[i + 2] === "-" ? 2 : 1;
        inputNext = "heredoc";
      } else {
        if (cmd[i + 1] === "&" || cmd[i + 1] === ">") i++;
        inputNext = "file";
      }
      continue;
    }
    if (c === ">") {
      const prev = cmd[i - 1];
      // `->`, `=>`, `<>` are not redirects; `2>` / `>>` are.
      if (prev === "-" || prev === "=" || prev === "<") {
        text += c;
        started = true;
        continue;
      }
      // A file descriptor prefix (`2>`) belongs to the operator, not a token.
      operator();
      if (cmd[i + 1] === "&") {
        i++;
        dupNext = true;
      }
      while (cmd[i + 1] === ">" || cmd[i + 1] === "|") i++;
      redirectNext = true;
      continue;
    }
    text += c;
    started = true;
  }
  endStatement();
  return statements;
}

// The text a here-document under an unquoted word gives its command (fix
// branch-first-guard-hardening, gate round 2): bash expands the body, where a
// `\` escapes only `$`, a backtick and `\` (a `\` + newline is gone already:
// `bodies`), and a quote is a character — so a shell that runs the text reads
// its quotes as quotes. Its substitutions run at the expansion (judged there,
// `judge`) and stay in the text, read again where it runs: over-read, never
// hidden. Taking the quotes out instead hid nothing, but kept `\$(…)` and
// `` \`…\` `` escaped, and they run.
function expandedBody(body) {
  return body.replace(/\\([$`\\])/g, "$1");
}

// Fix branch-first-guard-hardening (gate round 1): what bash does to a script
// before it reads words, done here before anything else reads it.
// A line continuation (`\` + newline, outside single quotes and comments) is
// dropped: `git swi\<nl>tch development` is `git switch development`. An
// ANSI-C string `$'…'`, where `\'` does not end the string, becomes a plain
// single-quoted one: read as `$` + `'…'`, its `\'` ended the quote early and
// the next quote opened one that hid the rest of the line.
// A here-document (`<<WORD`, then the lines up to one that is WORD) is not
// words of the line it hangs from: read as such, the `'` of an `it's` in its
// body opened a quote that hid every line after it. Its body is cut out like
// a command substitution (a mark in `subs`, in place of WORD) and judged where
// its command runs: a shell fed by it runs it as a script (`bash <<'EOF'`),
// and an unquoted WORD expands its substitutions there (`cat <<EOF && git
// commit` runs a `$(…)` of the body before the commit). The text is read in
// nested places as bash reads it: a script (the
// top, or inside `$( … )` — quotes in it are quotes, inside double quotes
// too), double quotes, and arithmetic (`(( … ))`, `$(( … ))`, where `<<` is a
// shift, not a here-document). A here-document never closed leaves the rest
// as the script it may be.
// Fix branch-first-guard-hardening (gate round 2): bash's own reading, where
// the guard's differed and hid what follows.
// - The here-document word is read as bash reads it (`delimiter`): `$'EOF'`,
//   `''`, a `\r` (a word character, not a blank: CRLF lines), a `\` + newline
//   inside it, `$(true)#` — the body closes where bash closes it. Under an
//   unquoted word a body line ending in `\` joins the next before the
//   comparison. The body goes to `subs` as `{ kind: "heredoc", body, quoted }`
//   (`body` null while it is not closed) and its mark replaces the word: the
//   statement that reads it decides whether it is a script (`judge`).
// - A comment starts only at the start of a word (after a blank — space, tab,
//   newline — or an operator; not after an escaped blank, not after a `\r`),
//   never inside `${…}` (`${x:-a #b}`) or arithmetic, and its text is dropped:
//   nothing in it runs, so nothing in it is read (a `$((` nested thousands deep
//   in a comment is no work).
// - `$((` opens arithmetic (where `<<` is a shift and `#` a base), and `${`
//   opens a parameter expansion that closes at its `}`.
// - An ANSI-C string is decoded (`ansiC`): it is the text bash runs —
//   `bash -c $'git switch development'` — and the text the rules read.
// - A body under an unquoted word is given to its command as bash expands it
//   (`expandedBody`); its substitutions run at the expansion, where a quote of
//   the body is a character (`judge`).
function unfold(text, subs) {
  let out = "";
  const stack = [{ kind: "script", depth: 0, docs: [] }];
  // The next character starts a word (a `#` there opens a comment).
  let wordStart = true;
  // `<<` at `i` in a script: the word after it closes the body; quoted in any
  // part, the body is not expanded. Returns the index of its last character.
  const hereDoc = (i, at) => {
    let j = i + 2;
    const dash = text[j] === "-";
    if (dash) j++;
    while (text[j] === " " || text[j] === "\t") j++;
    const { word, quoted, end } = delimiter(text, j);
    // A here-document cut out already (a script read again: the body of a
    // substitution) keeps its mark.
    if (/^\u0001\d+\u0001$/.test(word)) {
      out += "<<" + word;
      return end - 1;
    }
    const doc = { kind: "heredoc", body: null, quoted };
    out += `<<\u0001${subs.push(doc) - 1}\u0001`;
    // No word at all is bash's syntax error: no body to read.
    if (word || quoted) at.docs.push({ word, dash, quoted, doc });
    return end - 1;
  };
  // The bodies of the here-documents of the line that ends at `i` (a newline):
  // each runs to the line that is its word (tabs stripped under `<<-`). One
  // never closed leaves the rest as the script it may be. Returns the index of
  // the last character read.
  const bodies = (i, at) => {
    let p = i + 1;
    for (const { word, dash, quoted, doc } of at.docs.splice(0)) {
      let body = "";
      let q = p;
      let closed = false;
      while (q < text.length && !closed) {
        let line = "";
        for (;;) {
          const nl = text.indexOf("\n", q);
          const end = nl === -1 ? text.length : nl;
          const part = text.slice(q, end);
          q = end + 1;
          // Under an unquoted word, `\` + newline is removed: the next line
          // is part of this one.
          const joined = !quoted && nl !== -1 && /(?:^|[^\\])(?:\\\\)*\\$/.test(part);
          line += joined ? part.slice(0, -1) : part;
          if (!joined) break;
        }
        if ((dash ? line.replace(/^\t+/, "") : line) === word) closed = true;
        else body += line + "\n";
      }
      if (!closed) break;
      doc.body = body;
      p = q;
    }
    return p - 1;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const at = stack[stack.length - 1];
    if (c === "\\" && i + 1 < text.length) {
      if (text[i + 1] !== "\n") {
        out += c + text[i + 1];
        wordStart = false;
      }
      i++;
    } else if (c === "$" && text[i + 1] === "(") {
      stack.push({ kind: text[i + 2] === "(" ? "arithmetic" : "script", depth: 0, docs: [] });
      out += "$(";
      i++;
      wordStart = true;
    } else if (c === "$" && text[i + 1] === "{") {
      stack.push({ kind: "${", quoted: at.kind === '"' });
      out += "${";
      i++;
      wordStart = false;
    } else if (at.kind === '"') {
      if (c === '"') stack.pop();
      out += c;
    } else if (at.kind === "${" && c === "}") {
      stack.pop();
      out += c;
    } else if (c === "'" && !at.quoted) {
      const close = text.indexOf("'", i + 1);
      const end = close === -1 ? text.length : close + 1;
      out += text.slice(i, end);
      i = end - 1;
      wordStart = false;
    } else if (c === '"') {
      stack.push({ kind: '"' });
      out += c;
      wordStart = false;
    } else if (c === "$" && text[i + 1] === "'") {
      // Round 2: decoded as bash decodes it (`ansiC`), into a single-quoted
      // string — the text bash runs: `bash -c $'git switch development'`.
      let j = i + 2;
      while (j < text.length && text[j] !== "'") j += text[j] === "\\" ? 2 : 1;
      out += "'" + ansiC(text.slice(i + 2, j)).replaceAll("'", "'\\''") + "'";
      i = j;
      wordStart = false;
    } else if (at.kind === "${") {
      out += c;
    } else if (c === "(" || c === ")") {
      if (c === "(" && at.kind === "script" && text[i + 1] === "(") stack.push({ kind: "arithmetic", depth: 0, docs: [] });
      else if (c === "(") at.depth++;
      else if (at.depth > 0) at.depth--;
      else if (stack.length > 1) stack.pop();
      out += c;
      // `$(…)#x` is one word: after a `)` a `#` is read as text (over-read,
      // never hidden).
      wordStart = c === "(";
    } else if (at.kind === "arithmetic") {
      out += c;
    } else if (c === "#" && wordStart) {
      // A comment runs to the end of its line, backslashes and quotes
      // included; the newline stays.
      const nl = text.indexOf("\n", i);
      i = (nl === -1 ? text.length : nl) - 1;
    } else if (c === "<" && text[i + 1] === "<" && text[i + 2] !== "<" && text[i - 1] !== "<") {
      i = hereDoc(i, at);
      wordStart = false;
    } else if (c === "\n" && at.docs.length) {
      out += c;
      i = bodies(i, at);
      wordStart = true;
    } else {
      out += c;
      wordStart = " \t\n;&|<>".includes(c);
    }
  }
  return out;
}

// The word after `<<`, read as bash reads a here-document word (fix
// branch-first-guard-hardening, gate round 2): it runs to a blank (space, tab,
// newline — a `\r` is part of it) or an operator; a `\` + newline is dropped;
// quotes are removed — `'…'`, `"…"`, `$'…'` (its escapes decoded) and `$"…"` —
// and any of them, or a `\`, makes the word quoted (the body is not expanded);
// `$(…)`, `${…}` and backticks are part of the word as written (bash expands
// nothing in it). Returns the word, whether it is quoted, and the index after it.
function delimiter(text, j) {
  let word = "";
  let quoted = false;
  // Index just past the closer of the group opened at `from` (`(`/`)` or
  // `{`/`}` with nesting; quotes skipped), or the end of the text.
  const group = (from, open, shut) => {
    let depth = 0;
    for (let k = from; k < text.length; k++) {
      const c = text[k];
      if (c === "\\") k++;
      else if (c === "'" || c === '"') {
        const e = text.indexOf(c, k + 1);
        k = e === -1 ? text.length : e;
      } else if (c === open) depth++;
      else if (c === shut && --depth === 0) return k + 1;
    }
    return text.length;
  };
  while (j < text.length && !" \t\n;&|()<>".includes(text[j])) {
    const c = text[j];
    if (c === "\\") {
      if (text[j + 1] !== "\n") {
        quoted = true;
        word += text[j + 1] ?? "";
      }
      j += 2;
    } else if (c === "'" || (c === "$" && text[j + 1] === "'")) {
      const from = c === "$" ? j + 2 : j + 1;
      let e = from;
      while (e < text.length && text[e] !== "'") e += c === "$" && text[e] === "\\" ? 2 : 1;
      const raw = text.slice(from, e);
      word += c === "$" ? ansiC(raw) : raw;
      quoted = true;
      j = e + 1;
    } else if (c === '"' || (c === "$" && text[j + 1] === '"')) {
      let e = c === "$" ? j + 2 : j + 1;
      for (; e < text.length && text[e] !== '"'; e++) {
        if (text[e] === "\\" && '"\\$`\n'.includes(text[e + 1] ?? "x")) {
          if (text[e + 1] !== "\n") word += text[e + 1];
          e++;
        } else word += text[e];
      }
      quoted = true;
      j = e + 1;
    } else if (c === "$" && (text[j + 1] === "(" || text[j + 1] === "{")) {
      const e = text[j + 1] === "(" ? group(j + 1, "(", ")") : group(j + 1, "{", "}");
      word += text.slice(j, e);
      j = e;
    } else if (c === "`") {
      let e = j + 1;
      while (e < text.length && text[e] !== "`") e += text[e] === "\\" ? 2 : 1;
      word += text.slice(j, e + 1);
      j = e + 1;
    } else {
      word += c;
      j++;
    }
  }
  return { word, quoted, end: Math.min(j, text.length) };
}

// The text of an ANSI-C string `$'…'` (between its quotes), its escapes
// decoded as bash decodes them; a NUL ends it (`$'a\0b'` is `a`).
function ansiC(raw) {
  const simple = { a: "\x07", b: "\b", e: "\x1b", E: "\x1b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", "\\": "\\", "'": "'", '"': '"', "?": "?" };
  const text = raw.replace(/\\(?:([0-7]{1,3})|x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{1,4})|U([0-9a-fA-F]{1,8})|c(.)|(.))/gs, (all, oct, hex, u4, u8, ctl, one) => {
    if (oct) return String.fromCharCode(parseInt(oct, 8) & 0xff);
    if (hex) return String.fromCharCode(parseInt(hex, 16));
    if (u4 || u8) return String.fromCodePoint(Math.min(parseInt(u4 || u8, 16), 0x10ffff));
    if (ctl) return String.fromCharCode(ctl.charCodeAt(0) & 0x1f);
    return Object.hasOwn(simple, one) ? simple[one] : all;
  });
  return text.split("\0")[0];
}

// The command substitutions of a script — `…`, $(…), <(…), >(…) — cut out of
// it: each is a command of its own, run wherever it stands, even inside double
// quotes. `outer` is the script with a mark in the place of each (its index in
// `subs`, between two \u0001); single-quoted text is left as it is, and so is
// arithmetic `$((…))` — but not a substitution inside it, which runs (fix
// branch-first-guard-hardening, gate round 1). `$((` is arithmetic only when
// its `((` closes as `))`, as bash reads it: `$((cmd); (cmd))` is a command
// substitution. A process substitution (`<(…)`, `>(…)`) runs beside the
// command, not before it: `shape.unordered` is set.
// Fix branch-first-guard-hardening (gate round 2): each entry is `{ kind:
// "sub", script, written }` — `written` is the substitution as the line wrote
// it, for a denial to quote instead of the `_` that stands in its place.
// `literal`: the text is the body of a here-document under an unquoted word,
// where a quote is a character and only the substitutions run. Arithmetic
// nested past MAX_NESTING is unreadable (it used to overflow the stack).
function cutSubstitutions(text, subs, shape = {}, level = 0, literal = false) {
  if (level > MAX_NESTING) unreadable(`arithmetic nested more than ${MAX_NESTING} levels deep`);
  let outer = "";
  let single = false;
  let double = false;
  const mark = (body, written) => `\u0001${subs.push({ kind: "sub", script: body, written }) - 1}\u0001`;
  // Index just past the `)` that closes the `(` before `from`.
  const close = (from) => {
    let depth = 1;
    let q = null;
    for (let j = from; j < text.length; j++) {
      const c = text[j];
      if (q) {
        if (c === "\\" && q === '"') j++;
        else if (c === q) q = null;
      } else if (c === "\\") j++;
      else if (c === "'" || c === '"') q = c;
      else if (c === "(") depth++;
      else if (c === ")" && --depth === 0) return j + 1;
    }
    return text.length + 1;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (single) {
      if (c === "'") single = false;
      outer += c;
    } else if (c === "\\" && i + 1 < text.length) outer += c + text[++i];
    else if (c === "'" && !double && !literal) {
      single = true;
      outer += c;
    } else if (c === '"' && !literal) {
      double = !double;
      outer += c;
    } else if (c === "`") {
      let j = i + 1;
      while (j < text.length && text[j] !== "`") j += text[j] === "\\" ? 2 : 1;
      outer += mark(text.slice(i + 1, j), text.slice(i, j + 1));
      i = j;
    } else if (text[i + 1] === "(" && (c === "$" || (!double && !literal && (c === "<" || c === ">")))) {
      const end = close(i + 2);
      const body = text.slice(i + 2, end - 1);
      const written = text.slice(i, end);
      // `$((cmd); (cmd))`: its `((` does not close as `))`, so it is a
      // command substitution whose script starts with a subshell.
      if (c === "$" && body.startsWith("(") && close(i + 3) !== end - 1) outer += mark(body, written);
      else {
        // The substitutions inside arithmetic run where it stands.
        if (c === "$" && body.startsWith("(")) outer += (cutSubstitutions(body, subs, shape, level + 1).match(/\u0001\d+\u0001/g) ?? []).join("");
        if (c !== "$") shape.unordered = true;
        // `$((1 + 2))` computes, it runs nothing.
        outer += c === "$" && body.startsWith("(") ? "_" : mark(body, written);
      }
      i = end - 1;
    } else outer += c;
  }
  return outer;
}

if (input.tool_name === "Bash") {
  const cmd = String(input.tool_input?.command || "");
  const targets = new Set();
  const removals = new Set();
  // The command each statement runs, and every word read: what the text rule
  // below judges.
  const names = [];
  const seen = [cmd];
  const isFlag = (t) => t.startsWith("-");
  // Paths are resolved against the directory the command is in at that
  // point: a `cd <dir> &&` earlier in the same command moves it.
  // Paths stay as typed while the command has not changed directory, so the
  // denial quotes what the model wrote.
  const base = resolve(input.cwd || ".");
  let dir = base;
  // Where the command says it went, whether or not that directory exists yet
  // (`mkdir -p d && cd d`): what the protected-directory rule reads.
  let went = base;
  // A `cd` into a directory that does not exist yet (a package not created
  // yet, `mkdir -p d && cd d`) leaves `dir` where it was: the shell then stops
  // (`&&`) or writes where it stands (`;`). A relative write target is judged
  // in both places — fail closed (fix hooks-package-contracts).
  const at = (t) => (isAbsolute(t) || dir === base ? t : resolve(dir, t));
  const write = (t) => {
    targets.add(at(t));
    if (!isAbsolute(t) && resolve(base, dir) !== went) targets.add(resolve(went, t));
  };
  // Every directory the command is in at some point — where it starts and
  // each literal destination, as written and as the disk resolves it (a
  // symlink). They are text for the rule: `cd .claude && cd state` names the
  // state directory without ever spelling it.
  const places = [base];
  // The first destination that is not a literal path.
  let blind = null;
  // Fix branch-first-guard-hardening (gate round 2): every directory the
  // shell is in at some point of the line (where it starts, and each `cd`/`env
  // -C` that lands on a directory). A function, a trap or a loop body runs
  // where the shell is when it runs, not where it is written: on the passes of
  // a line out of written order (`everywhere`), each git statement is judged
  // in every one of them.
  const visited = new Set([base]);
  let everywhere = false;
  // Words that held a command substitution are not literal either: they go
  // in `computed` (declared with the git moves, which read it too).
  const subs = [];
  // AC-14: the hook that records the user's answers runs only when Claude
  // Code calls it. Run from a shell, its payload is whatever the command says.
  if (cmd.includes("answer-gate"))
    deny(
      "Blocked: this command names `answer-gate` — the hook that records the user's answers runs only from Claude Code, " +
        `after an AskUserQuestion. Ask the question (\`${gcliShort("wf")} spec-question\`, \`${gcliShort("wf")} merge-question\`, \`${gcliShort("wf")} mainline-question\`) instead.`
    );

  // specs-ask-many-questions AC-18: the run of interview-record.mjs and a
  // subagent's `--no-interview` are judged statement by statement (`judge`:
  // `recordRun`, `waiverRun`). Every word of the line judged so far, free of
  // quotes: what a substitution prints or `xargs` appends may be any of them.
  const heard = [];
  // What a variable of the line may hold (gate round 2): the values of its
  // assignments (`F=…`, `export F=…`, `printf -v`, `set -- …`), the list of a
  // `for`/`select` loop, and what their substitutions read — not every word of
  // the line (`wc -l <hook> && node --test "$F"` runs no hook). Once a `read`
  // or `mapfile` fills a variable from input (`readsInput`), it may hold any
  // word the line names.
  const bound = [];
  let readsInput = false;

  // pipeline-essentials AC-6: a command that names the pipeline state directory is
  // allowed only as a strict read (a list of verbs and options, `state-read.mjs`).
  const stateRead = stateReadVerdict(cmd, base, process.env);
  const denyStateRead = () =>
    deny(
      `Blocked: this command names the pipeline state directory (.claude/state/…) and is not a strict read: ${stateRead.problem}. ` +
        "Only cat, head, tail, grep, ls, wc, diff, stat, sed -n, jq and find (listed predicates) may read it — one literal verb per segment, " +
        "joined by | || && ; or a newline, with no $, backtick, <, >, & of background or redirect except to /dev/null (and 2>&1). " +
        `Or read the state with \`${gcli("wf")} get\`.`
    );
  // The shell inside the state directory (jscpd-tests-state-read AC-5): every command names
  // it, and a write by a bare file name gets this verdict, not the one of the file it hits.
  if (stateRead.problem && stateRead.problem.includes("alone first")) denyStateRead();
  inspect(cmd, 0);
  for (const t of [...targets, ...removals]) denyUserOnly(t);
  if (stateRead.problem) denyStateRead();
  // A line that may run out of written order: judged again, now that every
  // tree's possible branches hold every move of the line (fix
  // branch-first-guard-hardening, gate round 1). Its write targets do not
  // depend on the moves: the second pass finds the ones the first did.
  // Round 2: on these passes each git statement is judged in every directory
  // the line visits (`everywhere`); the second pass records the moves made
  // there, and the third judges every commit against them.
  if (unordered) {
    everywhere = true;
    inspect(cmd, 0);
    inspect(cmd, 0);
  }
  // The one rule (AC-14.j–m). Anything other than a plain reader runs — a
  // redirect to a file is not a plain read — and the command names a
  // protected directory or goes somewhere this hook cannot read.
  if (!names.every((n) => READERS.has(n))) {
    // `a//b` and `a/./b` are `a/b`.
    const text = [...seen, ...places].join("\n").split(sep).join("/").replace(/\/(\.?\/)+/g, "/");
    // A strict read of the state (checked above) leaves only the heavy queue to this rule.
    const named = (stateRead.names ? /gated-heavy/ : PROTECTED_NAME).exec(text)?.[0];
    const mention =
      " The rule reads the text: a command that only mentions the path (a commit message) is denied too — keep the path out of " +
      "the command line (`git commit -F <file>`), and run from the repository root.";
    if (named === "gated-heavy")
      deny(
        "Blocked: this command names the heavy-queue directory (gated-heavy, where config.json holds the limits of this machine) or " +
          "moves into it, and runs more than a plain read — only the user's answer changes the limits. Read them with " +
          `\`${gcli("heavy-slot")} config\`; change one with \`${gcliShort("heavy-slot")} config-question <key> <value>\`.` +
          mention
      );
    if (named)
      deny(
        "Blocked: this command names the pipeline state directory (.claude/state/…) or moves into it, and runs more than a plain read — " +
          `only the pipeline hooks and wf.mjs write there. Read a file with cat/grep/head/tail alone, or the state with \`${gcli("wf")} get\`.` +
          mention
      );
    if (blind !== null)
      deny(
        `Blocked: this command changes directory to "${blind}", which is not a literal path (a variable, a glob, a substitution), and runs ` +
          "more than a plain read — it cannot be shown to stay out of the pipeline state (.claude/state) and the heavy-queue directory. " +
          "Write the directory out: `cd server && npm run lint:ci`."
      );
  }
  for (const t of targets) guard(t, "Bash");
  allow();

  // A shell given a script (`sh -c`, `eval`) is judged by the statements of
  // that script, at any depth.
  // A script is judged in a directory of its own: a `cd` inside it ends with
  // it, and so does a `cd` inside a `( … )` group.
  // Fix branch-first-guard-hardening (gate round 2): `consumed` — what the
  // script prints is used by the line (it is a substitution, or its shell's
  // output is piped on): a here-document its statements print may run there.
  // Nested past MAX_NESTING levels it is unreadable, never skipped.
  // interview-minors AC-6/AC-7: `carried` — the script is a substitution of a
  // statement that carries text, so what it prints is that text; `cited` — the
  // script is such text itself, which nothing runs here: the hook guard does
  // not judge the hook it names, every other guard does.
  function inspect(text, depth, consumed = false, carried = false, cited = false) {
    if (depth > MAX_NESTING)
      unreadable(`a command nested more than ${MAX_NESTING} levels deep (substitutions, \`bash -c\`, \`eval\`, \`trap\`)`);
    const outer = [dir, went];
    const groups = [];
    const shape = {};
    const statements = scan(cutSubstitutions(unfold(text, subs), subs, shape));
    // An empty `()` only ever defines a function (`f() { …; }`): its body runs
    // where it is called, after moves written later.
    if (shape.unordered || statements.unordered || statements.some((t, k) => t === GROUP_OPEN && statements[k + 1] === GROUP_CLOSE))
      unordered = true;
    const fed = consumed || statements.piped === true;
    // What the statement prints is the text only when it stands alone: a pipe,
    // a `&`, a group, a process substitution or another statement may take its
    // output elsewhere.
    const alone = carried && statements.length === 1 && !statements.unordered && !shape.unordered;
    for (const toks of statements) {
      if (toks === GROUP_OPEN) groups.push([dir, went]);
      else if (toks === GROUP_CLOSE) [dir, went] = groups.pop() ?? [dir, went];
      else statement(toks, depth, fed, alone, cited);
    }
    [dir, went] = outer;
  }

  // Follow a directory change: `cd`, `pushd`, `env -C`. `as`: the destination
  // as the line wrote it (a substitution, not its `_`), for the denial.
  function move(dest, as = dest) {
    if (NOT_LITERAL.test(dest) || computed.has(dest)) {
      blind ??= as;
      return;
    }
    const path = dest.replace(/^~(?=\/|$)/, homedir());
    const next = at(path);
    if (isDir(next)) dir = next;
    visited.add(dir);
    went = resolve(went, path);
    places.push(went);
    try {
      places.push(realpathSync(went));
    } catch {
      /* not on disk (yet): the path as written is all there is */
    }
  }

  // AC-18: a glob given to a command may expand to the hook where it stands:
  // its last segment may be the name (`globNames`) and its directory is
  // computed, or is the hooks directory, or holds a copy — `dist/*` cannot be
  // it, `.claude/hooks/*` (or `*` in the hooks directory) can.
  function globReaches(word) {
    if (!globNames(word, RECORD)) return false;
    const cut = word.lastIndexOf("/");
    const head = cut === -1 ? "." : word.slice(0, cut) || "/";
    if (NOT_LITERAL.test(head) || computed.has(word) || blind !== null) return true;
    const path = head.replace(/^~(?=\/|$)/, homedir());
    return [dir, went].some((d) => {
      const p = resolve(d, path);
      return basename(p) === "hooks" || existsSync(join(p, RECORD));
    });
  }

  // AC-18: the statement may run interview-record.mjs. An allowlist (gate
  // round 2: a list of launchers to unwrap let `taskset`, `npx`, `flock`,
  // `find -exec`, `xargs -a` through). A word "may be the hook" when it holds
  // the name, is a glob that may expand to it, or is built by the shell from a
  // word that names it (`fills`: what its substitutions read; `bound`: what a
  // variable may hold). Denied: such a word as the command; an assignment
  // whose value is code naming it (`NODE_OPTIONS=--import=<it>`); then by the
  // command — readers, `git`, binders and printers (not `fed`) run none of
  // their words; `xargs` that appends to any other command, in a line that
  // names it; `node` by what it runs (`nodeRuns`: a module, the script, a
  // `--test` file, the code of `-e`/`-p`, a program read from its input) —
  // `node <other script> <it>` and `node --check <it>` pass; `sed`/`awk` by
  // their code (a bare path is a file they read); any other command, by every
  // word (a nested `node` by what it runs, a nested `xargs` by the line) and
  // the input it may run.
  function recordRun(argv, name, rest, stdin, found, fills, fed, textOnly = false) {
    const names = (w) => RECORD_NAMED.test(w) || globNames(w, RECORD);
    const lineNames = () => RECORD_NAMED.test(cmd) || heard.some(names);
    const held = (w) => w.includes("$") && (readsInput ? lineNames() : bound.some(names));
    const built = (w) => held(w) || (fills.get(w) ?? []).some((f) => names(f) || held(f));
    const runs = (w) => w.includes(RECORD) || globNames(w, RECORD) || built(w);
    const values = [...found.set, ...(SETTERS.has(name) ? rest : [])].map((w) => /^[A-Za-z_]\w*\+?=(.*)$/s.exec(w)?.[1] ?? "");
    const nested = (cmdName) => argv.findIndex((w, k) => k > 0 && w.split("/").pop() === cmdName);
    const mayRun = () => {
      if (runs(argv[0] ?? "") || values.some((v) => v.includes(RECORD) && !BARE_PATH.test(v))) return true;
      if (textOnly) return false;
      if (TEXT_ONLY.has(name) || BINDERS.has(name) || ((PRINTERS.has(name) || !argv.length) && !fed)) return false;
      if (found.appends === true && lineNames()) return true;
      if (name === "node") {
        const r = nodeRuns(rest);
        return r.files.some(runs) || r.code.some((w) => w.includes(RECORD) || built(w)) || (r.stdin && stdin.some((d) => d.script.includes(RECORD)));
      }
      if (STREAM_EDITORS.has(name)) return rest.some((w) => (w.includes(RECORD) && !BARE_PATH.test(w)) || built(w));
      const node = nested("node");
      return (
        rest.some((w) => w.includes(RECORD) || globReaches(w) || built(w)) ||
        (node !== -1 && nodeRuns(argv.slice(node + 1)).files.some(runs)) ||
        (nested("xargs") !== -1 && lineNames()) ||
        ((!DATA_READERS.has(name) || fed) && stdin.some((d) => d.script.includes(RECORD)))
      );
    };
    if (mayRun())
      deny(
        "Blocked: this command may run `interview-record.mjs` — the hook that records the interview passes runs only from Claude Code, " +
          "when a spec-questioner ends (SubagentStop). A pass forged from a shell would open the interview lock by itself. " +
          "Reading it (`cat`, `grep`, `sed -n`), `git add`, `node <another script> <it>`, `node --check <it>` and " +
          "`node --test …/interview-record.test.mjs` pass, and so do the forms that carry text, for the main agent: " +
          "`git commit -F -`, `git tag -m`, `gh pr create --body`, `echo` and `printf` (not `gh pr create --body-file`/`-F`). Any other command given a word that may be it — its name, a glob that " +
          "may expand to it, a variable or substitution that may hold it, the operands `xargs` appends in a line that names it — " +
          "counts as running it (`taskset`, `npx`, `flock`, `find -exec` included)."
      );
  }

  // AC-18: a subagent's statement hands `--no-interview` to what it runs —
  // written in any quoting, or in a word the shell builds (a variable, a
  // substitution, the operands `xargs` appends) in a line that names it — and
  // can reach wf.mjs: `node` whose module or script is wf.mjs, a glob or a word
  // the shell builds, or that runs code (`-e`/`-p`, a program on its input);
  // a shell; any command not known to only read text. Gate round 2: readers,
  // `git`, printers (not `fed`), `sed`/`awk` reading files and `node --test`
  // reach nothing — searching for the flag passes. A script that calls wf.mjs
  // itself is indirection (`## Unproven risks`).
  function waiverRun(words, argv, name, rest, found, fed) {
    const named = () => cmd.includes("no-interview") || heard.some((w) => w.includes("no-interview"));
    if (!words.some((w) => w.includes(WAIVER)) && !((found.appends === true || argv.some(shellBuilt)) && named())) return;
    const reachesWf = () => {
      if (TEXT_ONLY.has(name) || ((PRINTERS.has(name) || !argv.length) && !fed)) return false;
      if (STREAM_EDITORS.has(name)) return rest.some((w) => w.includes("wf.mjs") && !BARE_PATH.test(w));
      if (name !== "node") return true;
      const r = nodeRuns(rest);
      if (r.test) return false;
      return r.files.some((w) => /(^|\/)wf\.mjs$/.test(w) || globNames(w, "wf.mjs") || shellBuilt(w)) || r.code.length > 0 || r.stdin;
    };
    if (reachesWf())
      deny(
        "Blocked: `--no-interview` is the main agent's escape, with a reason the user reads in the approval question — " +
          "a subagent (agent_type set) does not skip the interview. The guard sees only the literal form: the option written whole " +
          "on the line (also in a variable, between quotes, in a substitution or through `xargs`) handed to a command that can reach " +
          "`wf.mjs` (node running it or code, a shell, any command not known to only read text). An option the shell assembles from " +
          `pieces is not blocked (see \`## ${L("heading.unprovenRisks")}\`). Searching for it (\`grep\`, \`rg\`, \`git grep\`, \`sed -n\`) and \`node --test\` pass.`
      );
  }

  // `env -C <dir> <command>` moves for that one command.
  function statement(toks, depth, fed, carried, cited) {
    const outer = [dir, went];
    if (judge(toks, depth, fed, carried, cited)) [dir, went] = outer;
  }

  // Judges one statement; true when it ran under an `env -C`. `fed`: what it
  // prints is run or used by the line; `carried`, `cited`: see `inspect`.
  function judge(toks, depth, fed, carried, cited) {
    // A substitution runs its own command where it stands: judged there, like
    // a statement, before the one that holds it. A here-document mark stands
    // for the body its statement reads (`stdin`, judged once the command is
    // known); under an unquoted word, the substitutions of the body run here.
    // `shown`: each word with a substitution, as the line wrote it; `fills`:
    // the words its substitutions read (AC-18: what it may print).
    const stdin = [];
    const shown = new Map();
    const fills = new Map();
    // interview-minors AC-6: this statement carries text (see `carriesText`).
    const pre = unwrap(
      toks.filter((t) => !t.redirect && !t.input && t.text).map((t) => t.text),
      { set: [], chdir: [] }
    );
    const textual = input.agent_type === undefined && carriesText((pre[0] || "").split("/").pop(), pre.slice(1));
    // The exemption lifts the denial for citing the hook, not for writing it
    // (Q-27): a printer redirected onto the hook stays denied.
    if (textual && toks.some((t) => t.redirect && RECORD_NAMED.test(t.text)))
      deny(
        "Blocked: this command writes to `interview-record.mjs` — the hook that records the interview passes. Printing text that cites it " +
          "(`echo`, `printf`, a commit message) passes; redirecting a printer onto it does not."
      );
    for (const t of toks) {
      let ran = false;
      const from = heard.length;
      const written = t.text.replace(/\u0001(\d+)\u0001/g, (_, n) => {
        const s = subs[Number(n)];
        return s.kind === "sub" ? s.written : "";
      });
      t.text = t.text.replace(/\u0001(\d+)\u0001/g, (_, n) => {
        const s = subs[Number(n)];
        if (s.kind === "heredoc") {
          if (t.input === "heredoc" && s.body !== null) {
            const { body, quoted } = s;
            stdin.push({ script: quoted ? body : expandedBody(body), quoted });
            if (!quoted)
              for (const [, k] of cutSubstitutions(body, subs, {}, 0, true).matchAll(/\u0001(\d+)\u0001/g))
                inspect(subs[Number(k)].script, depth + 1, true, false, cited);
          }
          return "";
        }
        inspect(s.script, depth + 1, true, textual, cited);
        ran = true;
        return "_";
      });
      if (ran) {
        computed.add(t.text);
        shown.set(t.text, written);
        fills.set(t.text, [...(fills.get(t.text) ?? []), ...heard.slice(from)]);
      }
      // A here-string is the text of its word, fed to the command.
      if (t.input === "herestring") stdin.push({ script: t.text });
    }
    // Redirect targets. `>&1`-style fd dups are not files.
    for (const t of toks) {
      if (t.redirect && t.text && !(t.dup && /^(?:\d+-?|-)$/.test(t.text))) {
        write(t.text);
        if (t.text !== "/dev/null") names.push(">");
      }
    }
    seen.push(toks.map((t) => t.text).join(" "));
    heard.push(...toks.map((t) => t.text));
    // The words of the command. A loop, `function f { … }` or `coproc` before
    // it makes the line run out of written order (fix
    // branch-first-guard-hardening, gate round 1); `function` and its name, and
    // `coproc` (with its name before a `{`), are not the command. Round 2:
    // `time` (and its `-p`) is a keyword of the line, not the command — `time
    // for …` is a loop.
    const words = [];
    let lead = true;
    let timed = false;
    const all = toks.filter((t) => !t.redirect && !t.input).map((t) => t.text);
    for (let k = 0; k < all.length; k++) {
      const w = all[k];
      if (lead && ORDERLESS.has(w)) {
        unordered = true;
        if (w === "function") {
          k++;
          continue;
        }
        if (w === "coproc") {
          if (all[k + 2] === "{") k++;
          continue;
        }
      } else if (lead && (w === "time" || (timed && w.startsWith("-")))) timed = true;
      else if (lead && !KEYWORDS.has(w) && !/^[A-Za-z_]\w*\+?=/.test(w)) lead = false;
      words.push(w);
    }
    const found = { set: [], chdir: [] };
    const argv = unwrap(words.filter(Boolean), found);
    const name = (argv[0] || "").split("/").pop();
    const rest = argv.slice(1);
    const operands = rest.filter((t) => !isFlag(t));

    // specs-ask-many-questions AC-18: what a variable may hold from here on
    // (`bound`), then what this statement runs.
    const loop = name === "for" || name === "select" ? rest.indexOf("in") : -1;
    const binds = [
      ...found.set,
      ...(SETTERS.has(name) || name === "set" || (name === "printf" && rest.includes("-v")) ? rest : []),
      ...(loop === -1 ? [] : rest.slice(loop + 1)),
    ];
    for (const w of binds) bound.push(w.replace(/^[A-Za-z_]\w*\+?=/, ""), ...(fills.get(w) ?? []));
    if (name === "read" || name === "mapfile" || name === "readarray") readsInput = true;
    // interview-minors AC-6/AC-7: the body of a here-document with no expansion
    // is the text of the statement that carries it when a `cat` alone, with no
    // redirection, prints it into that statement's substitution (`carried`).
    const bodyCited =
      carried &&
      input.agent_type === undefined &&
      name === "cat" &&
      !toks.some((t) => t.redirect) &&
      stdin.length > 0 &&
      stdin.every((d) => d.quoted === true || !/[$`]/.test(d.script));
    if (!cited) recordRun(argv, name, rest, stdin, found, fills, fed, textual);
    if (input.agent_type !== undefined) waiverRun(words, argv, name, rest, found, fed);

    // AC-51.k: `NAME=…`, `env NAME=…`, `export NAME[=…]` — the statement sets
    // it. The words are already free of quotes (`HEAVY_SYS""TEMD_RUN=`).
    for (const word of [...found.set, ...(SETTERS.has(name) ? operands : [])]) {
      const why = HEAVY_SET.get(word.split(/\+?=/)[0]);
      if (why) deny(why);
    }
    for (const dest of found.chdir) move(dest, shown.get(dest) ?? dest);

    // Fix branch-first-guard-hardening (gate round 2): what the command reads
    // on its standard input (a here-document body, a here-string) runs as a
    // script where the command runs — `bash <<< "git switch development"` —
    // unless the command reads it as data and its output runs nowhere. A
    // statement that carries text reads it as data too (interview-minors
    // AC-6), and a cited body is still read, for every guard but the hook's.
    // Round 2: such a statement reads its input as the text it carries
    // (`git commit -F -`, `git tag -F -`) or not at all (`echo`, `printf`,
    // `gh pr create --body`) — a substitution among its words runs before the
    // input is opened — so, piped on, its here-document reaches the consumer
    // only as that text (AC-6, Q-13): cited. Not with `xargs` in front, which
    // turns that input into the words of the command it runs.
    const docCited = textual && found.appends !== true;
    if (!(DATA_READERS.has(name) || textual) || fed) for (const doc of stdin) inspect(doc.script, depth + 1, fed, false, cited || bodyCited || docCited);

    const flag = SHELLS.has(name) ? rest.findIndex((t) => /^-[A-Za-z]*c[A-Za-z]*$/.test(t)) : -1;
    // `trap '<script>' <signal>…` runs its script later — when the shell
    // exits or the signal comes: judged as a script, with the whole line's
    // moves (fix branch-first-guard-hardening, gate round 1).
    if (name === "trap") unordered = true;
    const trapped = name === "trap" ? operandsOf(rest, [])[0] : undefined;
    const script = name === "eval" ? rest.join(" ") : flag !== -1 ? rest[flag + 1] : trapped;
    if (script !== undefined) {
      inspect(script, depth + 1, fed, false, cited);
      return found.chdir.length > 0;
    }
    names.push(name);

    if (name === "cd" || name === "pushd") {
      // `cd -` is the previous directory: an operand, not an option.
      const dest = operands[0] ?? rest.find((t) => t === "-");
      if (dest) move(dest, shown.get(dest) ?? dest);
    } else if (name === "tee") {
      for (const t of operands) write(t);
    } else if (name === "touch") {
      // Every operand is created, not just the first.
      for (const t of operands) write(t);
    } else if (name === "mv" || name === "cp" || name === "install" || name === "rsync" || name === "ln") {
      // `-t <dir>` (also `-rt DIR`, `-tDIR`, `--target-directory=DIR`) names
      // the destination explicitly; otherwise it is the LAST operand —
      // `cp a b dest/` writes only `dest/`. `ln -sf src dst` swaps `dst` for
      // a link to anything.
      const c = copyArgs(name, rest);
      const explicit = c.target != null;
      const dest = explicit ? c.target : c.operands.length >= 2 ? c.operands[c.operands.length - 1] : null;
      if (dest) {
        write(dest);
        // Into a directory, each source lands as <dir>/<its name>: that is
        // the file written, and the one a protected path or the lock names.
        const sources = explicit ? c.operands : c.operands.slice(0, -1);
        const destAbs = resolve(dir, dest);
        if (explicit || dest.endsWith("/") || isDir(destAbs))
          for (const s of sources) targets.add(join(destAbs, basename(s.replace(/\/+$/, ""))));
        // Directory sources, globs and `-T` land names the line above never
        // sees. Near a protected directory, list what truly lands — or deny.
        for (const t of copyLandings(destAbs, sources, dir)) targets.add(t);
      }
    } else if (name === "sed") {
      // In-place only: `-i`, `-i.bak`, `--in-place`. A plain `sed -n` reads.
      if (rest.some((t) => /^-\w*i/.test(t) || t.startsWith("--in-place"))) {
        // Drop the script operand (`s/a/b/`), keep the files.
        for (const t of operands.slice(1)) write(t);
      }
    } else if ((name === "perl" || name === "ruby") && rest.some((t) => /^-\w*i/.test(t))) {
      // `perl -pi -e 's/x/y/' file` edits in place like `sed -i`. The value
      // of -e is the script; without -e the first operand is the script file.
      const script = rest.some((t) => t === "-e" || t === "-E");
      const files = operandsOf(rest, ["-e", "-E"]);
      for (const t of script ? files : files.slice(1)) write(t);
    } else if (name === "dd") {
      for (const t of rest) if (t.startsWith("of=")) write(t.slice(3));
    } else if (name === "rm" || name === "unlink" || name === "truncate") {
      for (const t of operands) removals.add(at(t));
    } else if (name === "git") {
      appended = found.appends === true;
      // An empty word is still a word to git (fix branch-first-guard-hardening,
      // gate round 1): `-C ""` stays where it is, and dropping the `""` made
      // `commit` the value of `-C`.
      const full = unwrap(words, { set: [], chdir: [] });
      const gitArgv = (full[0] || "").split("/").pop() === "git" ? full.slice(1) : rest;
      guardGit(gitArgv, dir);
      // A line out of written order: the statement may run in any directory
      // the line visits (fix branch-first-guard-hardening, gate round 2).
      if (everywhere) for (const d of visited) if (d !== dir) guardGit(gitArgv, d, true);
      for (const g of gitParses(gitArgv, dir)) {
        // `git -C $T`: like a blind `cd`, where it runs cannot be read —
        // unless the verb only reads (round 2: `git -C "$PWD" status`).
        if (g.blindDir !== null && !readsOnly(g.sub, g.rest)) blind ??= shown.get(g.blindDir) ?? g.blindDir;
        const gat = (t) => (isAbsolute(t) || g.dir === base ? t : resolve(g.dir, t));
        // `git checkout <rev> -- <paths>`, `git checkout <rev> <paths>` and
        // `git restore [--source=<rev>] <paths>` all rewrite files.
        if (g.sub === "checkout") {
          const dd = g.rest.indexOf("--");
          if (dd !== -1) for (const t of g.rest.slice(dd + 1)) removals.add(gat(t));
          else {
            const ops = operandsOf(g.rest, ["-b", "-B", "--orphan", "--conflict"]);
            // One operand is a branch unless it names a file; after a rev, the
            // rest are paths.
            const paths = ops.length === 1 ? ops.filter((t) => existsSync(gat(t))) : ops.slice(1);
            for (const t of paths) removals.add(gat(t));
          }
        }
        if (g.sub === "restore") for (const t of operandsOf(g.rest, ["-s", "--source", "--pathspec-from-file"])) removals.add(gat(t));
      }
    }
    return found.chdir.length > 0;
  }
}

// The operands and target directory of cp/mv/install/ln (rsync has no -t).
// A short-flag cluster holding `t` names the target: the rest of the cluster,
// or the next word. `-T` is --no-target-directory, not a target.
function copyArgs(name, rest) {
  if (name === "rsync") return { operands: rest.filter((t) => !t.startsWith("-")), target: null };
  const valued = name === "install" ? "tmgoS" : "tS";
  const operands = [];
  let target = null;
  for (let k = 0; k < rest.length; k++) {
    const t = rest[k];
    if (t === "--") {
      operands.push(...rest.slice(k + 1));
      break;
    }
    if (t.startsWith("--")) {
      const eq = t.indexOf("=");
      const flag = eq === -1 ? t : t.slice(0, eq);
      if (flag === "--target-directory") target = eq === -1 ? (rest[++k] ?? null) : t.slice(eq + 1);
      else if (eq === -1 && LONG_VALUED.has(flag)) k++;
      continue;
    }
    if (t.length > 1 && t.startsWith("-")) {
      for (let j = 1; j < t.length; j++) {
        if (!valued.includes(t[j])) continue;
        const v = j + 1 < t.length ? t.slice(j + 1) : (rest[++k] ?? null);
        if (t[j] === "t") target = v;
        break;
      }
      continue;
    }
    operands.push(t);
  }
  return { operands, target };
}

// Directories a copy must not fill blindly: `.claude/state` of the tree that
// owns the destination, and of the session's tree.
function protectedDirs(destAbs) {
  const out = [];
  for (const root of new Set([findRoot(destAbs), findRoot(input.cwd)])) {
    // findRoot falls back to the path itself when no tree owns it.
    if (existsSync(join(root, ".claude"))) out.push(join(root, ".claude", "state"));
  }
  return out;
}

// Every path below `abs`, relative to it — null past the cap (fail closed).
function listTree(abs, cap = 5000) {
  const out = [];
  const walk = (d, pre, depth) => {
    if (depth > 32) return false;
    let names;
    try {
      names = readdirSync(d);
    } catch {
      return false;
    }
    for (const n of names) {
      const rel = pre ? `${pre}/${n}` : n;
      out.push(rel);
      if (out.length > cap) return false;
      if (isDir(join(d, n)) && !walk(join(d, n), rel, depth + 1)) return false;
    }
    return true;
  };
  return walk(abs, "", 0) ? out : null;
}

// The files a copy into `destAbs` lands when that directory is protected or
// holds one: a directory source lands its whole tree, either under its own
// name or (`src/`, `src/.`, `-T`, a new destination) as the destination's
// contents — both are checked. A source this hook cannot list (a glob, a
// missing path, a tree past the cap) is denied: a guard that guesses the
// names does not guard.
function copyLandings(destAbs, sources, cwd) {
  const inside = (p) => p === destAbs || p.startsWith(destAbs.endsWith(sep) ? destAbs : destAbs + sep);
  if (!protectedDirs(destAbs).some(inside)) return [];
  const out = [];
  for (const s of sources) {
    const sAbs = resolve(cwd, s);
    if (/[*?[]/.test(s) || !existsSync(sAbs)) blindCopy(destAbs);
    if (!isDir(sAbs)) continue;
    const tree = listTree(sAbs);
    if (!tree) blindCopy(destAbs);
    for (const rel of tree) out.push(join(destAbs, rel), join(destAbs, basename(sAbs), rel));
  }
  return out;
}

function blindCopy(destAbs) {
  deny(
    `Blocked: a copy into "${destAbs}" whose sources are not plain files cannot be checked — copy the files one by one with Edit/Write. ` +
      "It could write a pipeline state file (.claude/state/…), which is written only by the pipeline hooks and by wf.mjs. " +
      "No tool may write or remove it."
  );
}

// NotebookEdit names its file `notebook_path` (AC-20: denied in the queue directory too).
denyUserOnly(input.tool_input?.file_path ?? input.tool_input?.notebook_path);
guardTestLock(input.tool_input?.file_path);
guard(input.tool_input?.file_path);
if (appendEdit) {
  recordLockAppend(appendEdit.root, appendEdit.rel, appendEdit.agent, appendEdit.content);
  permit("The implementer appends to this locked test: the edit only adds lines (appendOnlyProblems), recorded in lock-appends.jsonl.");
}
if (ownerEdit) permit("The test-owner edits this locked test on a recorded unlock request (wf.mjs unlock-request).");
allow();
