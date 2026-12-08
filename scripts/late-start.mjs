// late-start — what the SessionStart hook (session-marker) does, for a session
// in which it did not do it. Called by bash-output-filter on every Bash
// PreToolUse, and as a UserPromptSubmit hook of its own (main, below), so a
// late session is told at its first prompt.
//
// Two ways a session ends up without `gated` on the Bash PATH:
//   - late: Claude Code loaded the plugin after the session had started, so
//     SessionStart never reached session-marker. Seen when the plugin is
//     enabled in .claude/settings.json (enabledPlugins) but has no install
//     record for the project (`claude plugin install … --scope project` never
//     ran there): the session's later hooks run, its SessionStart did not.
//     Sign: no session marker.
//   - noenv: session-marker ran but Claude Code gave it no CLAUDE_ENV_FILE.
//     Sign: a marker with `env: false`.
//
// For both, each `gated` in command position of a Bash command is rewritten
// to this plugin's own cli/gated (an absolute path with no shell variable:
// the permission check reads the rewritten command, and `export PATH=…:$PATH`
// is a variable it cannot check). cli/gated sets GATED_ENGINE itself. The first
// call warns once: a systemMessage to the user naming the cause and the fix,
// and context for the model.
//
// A late session also gets the rest of SessionStart's work: the marker (`wf
// start` requires it — the hooks do run, they just started late) and the
// protocol slices forgotten for the main context (bash-output-filter, AC-16).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { findRoot, mainRoot } from "./state.mjs";
import { CLI_DIR, PLUGIN_NAME, PLUGIN_ROOT, VENDORED, pluginVersion, sessionMarkerPath } from "./plugin-root.mjs";
import { clearSent } from "./protocol-sent.mjs";
import { runAsMain } from "./run-as-main.mjs";

export const GATED_BIN = join(CLI_DIR, "gated");

// `gated-pipeline@<marketplace>` from the cache layout
// …/plugins/cache/<marketplace>/<plugin>/<version>/; the bare name elsewhere.
export function pluginId(root = PLUGIN_ROOT) {
  const plugin = dirname(root);
  const cache = dirname(dirname(plugin));
  return basename(cache) === "cache" && basename(plugin) === PLUGIN_NAME ? `${PLUGIN_NAME}@${basename(dirname(plugin))}` : PLUGIN_NAME;
}

const SAFE_WORD = /^[\w@%+=:,./-]+$/;
const shellWord = (s) => (SAFE_WORD.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);

// Words after which the next word is again in command position.
const LEADERS = new Set(["if", "then", "elif", "else", "do", "while", "until", "time", "nohup", "env", "command", "exec", "!", "{", "("]);
const ASSIGN = /^[A-Za-z_]\w*=/;

// `command` with every unquoted `gated` that stands in command position
// replaced by `bin`. Command position: the start, after ; & | && || a newline,
// `(`, `$(` or a backtick, after a leader word (`if`, `env`, `time`…) and after
// leading assignments (`X=1 gated …`). Quoted text, `gated` as an argument and
// words that only begin with gated are left alone.
export function rewriteGated(command, bin = GATED_BIN) {
  if (typeof command !== "string" || !command.includes("gated")) return command;
  const rep = shellWord(bin);
  let out = "";
  let i = 0;
  let atCommand = true;
  const n = command.length;
  while (i < n) {
    const c = command[i];
    if (c === " " || c === "\t") {
      out += c;
      i++;
      continue;
    }
    if (c === "\n" || c === ";" || c === "&" || c === "|" || c === "(" || c === "`") {
      out += c;
      i++;
      atCommand = true;
      continue;
    }
    if (c === "$" && command[i + 1] === "(") {
      out += "$(";
      i += 2;
      atCommand = true;
      continue;
    }
    if (c === ")") {
      out += c;
      i++;
      atCommand = false;
      continue;
    }
    // One word: up to unquoted blank or operator, quotes kept whole.
    let j = i;
    let quoted = false;
    while (j < n) {
      const d = command[j];
      if (d === "\\") {
        quoted = true;
        j += 2;
        continue;
      }
      if (d === "'" || d === '"') {
        quoted = true;
        const close = command.indexOf(d, j + 1);
        if (close === -1) return command; // unbalanced: leave the command alone
        j = close + 1;
        continue;
      }
      if (" \t\n;&|()`".includes(d) || (d === "$" && command[j + 1] === "(")) break;
      j++;
    }
    const word = command.slice(i, j);
    if (atCommand && !quoted && word === "gated") {
      out += rep;
      atCommand = false;
    } else {
      out += word;
      if (atCommand) atCommand = LEADERS.has(word) || ASSIGN.test(word);
    }
    i = j;
  }
  return out;
}

function readMarker(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function messages(kind) {
  const id = pluginId();
  const user =
    kind === "late"
      ? `gated-pipeline: this session started before Claude Code loaded the plugin, so its SessionStart hook did not run and \`gated\` is not on the Bash PATH. ` +
        `This usually means the plugin is enabled in .claude/settings.json but not installed for this project. ` +
        `For this session each \`gated\` call is rewritten to the plugin's own path. To fix it for good, run \`claude plugin install ${id} --scope project\` in this project and start a new session.`
      : "gated-pipeline: Claude Code gave the SessionStart hook no CLAUDE_ENV_FILE, so `gated` is not on the Bash PATH. " +
        "For this session each `gated` call is rewritten to the plugin's own path.";
  const model =
    "gated-pipeline: `gated` is not on the Bash PATH in this session; the plugin's hook rewrites each `gated …` call to the plugin's own path. " +
    "Keep writing `gated <tool>` (never the plugin's path: the engine guard denies it), and run it as its own Bash call, not chained after other commands — " +
    "another hook that rewrites the same command can drop the rewrite.";
  return { user, model };
}

// For a Bash PreToolUse payload: null when SessionStart did its job (or the
// engine is vendored, or the payload names no session), else
// `{ kind: "late"|"noenv", warn: { user, model } | null }`. Records what it
// did in the session marker, so the warning comes once per session.
export function lateStart(input) {
  if (VENDORED) return null;
  const sid = input?.session_id;
  if (typeof sid !== "string" || !sid) return null;
  const cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd();
  let file;
  try {
    file = sessionMarkerPath(mainRoot(cwd), sid);
  } catch {
    return null;
  }
  const marker = existsSync(file) ? readMarker(file) : null;
  if (marker && marker.env !== false) return null;
  const kind = marker ? (marker.late ? "late" : "noenv") : "late";
  const warn = marker?.warned ? null : messages(kind);
  try {
    const next = marker
      ? { ...marker, warned: true }
      : { session: sid, version: pluginVersion(), source: "late", late: true, env: false, warned: true, at: new Date().toISOString() };
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(next) + "\n");
    if (!marker) clearSent(findRoot(cwd), `main-${sid}`);
  } catch {
    /* a marker that cannot be written: the warning comes again next call */
  }
  return { kind, warn };
}

// As a UserPromptSubmit hook: the first prompt of a late session gets the
// warning, before any `gated` call is made (SessionStart, the usual place,
// is what did not run). Prints at most one JSON object, never blocks.
function main() {
  let input;
  try {
    input = JSON.parse(readFileSync(0, "utf8") || "{}");
  } catch {
    return;
  }
  if (input?.hook_event_name !== undefined && input.hook_event_name !== "UserPromptSubmit") return;
  const late = lateStart(input);
  if (!late?.warn) return;
  process.stdout.write(JSON.stringify({ systemMessage: late.warn.user, hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: late.warn.model } }) + "\n");
}

if (runAsMain(process.argv[1], import.meta.url)) {
  try {
    main();
  } catch {
    /* never blocks a prompt */
  }
}
