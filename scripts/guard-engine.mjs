#!/usr/bin/env node
// guard-engine — PreToolUse hook (Edit|Write|MultiEdit|NotebookEdit|Bash).
//
// The engine that judges an item lives outside the project, in the plugin
// cache: the old rule "do not edit .claude/hooks" protects nothing any more.
// This hook denies, with or without an active item:
//   - an Edit/Write/MultiEdit/NotebookEdit whose file lies under an installed
//     plugin (~/.claude/plugins/**, the plugin data directory included);
//   - a Bash command that names one of those directories and is not made only
//     of plain readers (cat, grep, ls, head, tail, wc, diff, stat);
//   - a Bash command that runs `gated <tool>` for a tool that is not public
//     (the hooks: a pass or an approval forged from a shell would open a gate).
//
// A plugin loaded with `claude --plugin-dir <checkout>` (developing the
// plugin itself) is not under ~/.claude/plugins and is not protected.
// A vendored copy (.claude/hooks inside the project) is guarded by
// guard-stage's own rules; this hook does nothing there.
import { readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { VENDORED, dataRoot } from "./plugin-root.mjs";
import { runAsMain } from "./run-as-main.mjs";

export const PUBLIC_TOOLS = new Set([
  "wf", "backwards-proof", "gate-diff", "gate-mechanic", "gate-mutate", "gate-stats", "go-run", "heavy-slot",
  "interface-check", "llm-mutants", "merge-approved", "night-run", "node-options", "okf-check", "red-check",
  "retire", "spec-extract", "spec-rows", "summary-facts", "summary-page", "test-dedupe", "test-output",
  "test-weight", "token-ledger", "token-report", "worktree-env", "config", "okf-migrate", "hook-tests", "origin", "root", "path",
]);
const READERS = new Set(["cat", "grep", "ls", "head", "tail", "wc", "diff", "stat"]);

export function protectedDirs(home = homedir()) {
  return [resolve(home, ".claude", "plugins"), resolve(dataRoot())];
}

const inside = (p, dir) => p === dir || p.startsWith(dir + sep);

// The path as the disk resolves it: its nearest existing ancestor through
// realpath, the rest as written (a file not created yet).
function real(p) {
  let head = p;
  const tail = [];
  while (true) {
    try {
      return resolve(realpathSync(head), ...tail.reverse());
    } catch {
      const up = dirname(head);
      if (up === head) return p;
      tail.push(head.slice(up.length + 1));
      head = up;
    }
  }
}

export function editDenial(filePath, cwd, home = homedir()) {
  if (typeof filePath !== "string" || !filePath) return null;
  const abs = resolve(cwd || process.cwd(), filePath.replace(/^~(?=\/|$)/, home));
  const dirs = protectedDirs(home);
  if (dirs.some((d) => inside(abs, d) || inside(real(abs), real(d))))
    return `Blocked: ${filePath} belongs to an installed Claude Code plugin — the gated pipeline's engine and its data live there. ` +
      "The engine that checks this work is never edited from inside it; change the plugin in its own repository and release it.";
  return null;
}

// Statements of a shell line, split on ; && || | and newlines (quotes kept
// whole): enough to read each command's first word.
function statements(cmd) {
  const out = [];
  let cur = "";
  let q = null;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (q) {
      cur += c;
      if (c === "\\" && q === '"') cur += cmd[++i] ?? "";
      else if (c === q) q = null;
      continue;
    }
    if (c === "'" || c === '"') { q = c; cur += c; continue; }
    if (c === "\\") { cur += c + (cmd[++i] ?? ""); continue; }
    if (c === ";" || c === "\n" || c === "|" || c === "&") {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const words = (stmt) => stmt.split(/\s+/).filter(Boolean).map((w) => w.replace(/^["']|["']$/g, ""));
const ASSIGN = /^[A-Za-z_]\w*=/;

export function bashDenial(cmd, home = homedir()) {
  if (typeof cmd !== "string" || !cmd.trim()) return null;
  const stmts = statements(cmd).map(words).map((w) => {
    while (w.length && (ASSIGN.test(w[0]) || ["env", "command", "exec", "time", "nohup", "!", "{", "("].includes(w[0]))) w.shift();
    return w;
  });
  for (const w of stmts) {
    const prog = (w[0] ?? "").split("/").pop();
    if (prog === "gated" && w[1] && !PUBLIC_TOOLS.has(w[1]) && !w[1].startsWith("-"))
      return `Blocked: \`gated ${w[1]}\` is not a tool the model runs — ${w[1]} is a hook of the pipeline, run only by Claude Code. ` +
        "A pass, an unlock or an answer forged from a shell would open a gate by itself.";
  }
  const text = cmd.replace(/["']/g, "").replace(/\$\{?HOME\}?/g, home).replace(/(^|[\s=:])~(?=\/)/g, `$1${home}`);
  // GATED_ENGINE and `gated path|root` in a substitution spell the engine's
  // directory without naming it: `node "$(gated path interview-record)"` would
  // run a hook from a shell. They count as naming it.
  const viaEngine = /\$\{?GATED_ENGINE\b|(\$\(|`)\s*gated\s+(path|root)\b/.test(cmd);
  const names = viaEngine || /\.claude\/plugins(\/|\b)/.test(text) || protectedDirs(home).some((d) => text.includes(d));
  if (!names) return null;
  if (stmts.every((w) => READERS.has((w[0] ?? "").split("/").pop()))) return null;
  return "Blocked: this command names the installed plugins' directory (~/.claude/plugins), where the gated pipeline's engine and data live. " +
    "Only plain readers (cat, grep, ls, head, tail, wc, diff, stat) may name it; run the pipeline's tools as `gated <tool>`.";
}

function main() {
  if (VENDORED) return;
  let input;
  try {
    input = JSON.parse(readFileSync(0, "utf8") || "{}");
  } catch {
    return;
  }
  const ti = input?.tool_input ?? {};
  let reason = null;
  if (input.tool_name === "Bash") reason = bashDenial(String(ti.command ?? ""));
  else if (["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(input.tool_name))
    reason = editDenial(ti.file_path ?? ti.notebook_path, input.cwd);
  if (!reason) return;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }) + "\n");
}

if (runAsMain(process.argv[1], import.meta.url)) main();
