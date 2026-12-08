#!/usr/bin/env node
// guard-origin-tracer — PreToolUse rail for the `origin-tracer` agent only (defect-origin-trace AC-18).
// Bash passes only as `gated origin git|resolve …` (`node .claude/hooks/origin.mjs …` in a vendored copy) (the read subcommands; `write` and
// `backfill` stay with the main agent), every argument from an allowlist the shell cannot expand; Read, Grep
// and Glob are refused on `.env*`, the pipeline state directory, key/secret files, the git directory
// (`.git/**`: logs and config carry names and e-mails) and the deny-name list. Any other agent passes intact.
// A broken guard never blocks a tool call.

import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { readHookInput, deny } from "./state.mjs";
import { isExcludedPath } from "./origin.mjs";
import { bareAgent, cli } from "./plugin-root.mjs";

const AGENT = "origin-tracer";
// The Bash tool hands the command to the user's shell (zsh here, bash elsewhere), which expands every argument
// before node starts. A denylist of characters keeps missing syntax (zsh glob qualifiers `a(e:'cmd':)`, `=(cmd)`,
// `=cmd`, `~`, braces, `!`, `^`/`#` under extended_glob), so each argument is allowlisted instead: plain
// characters neither shell expands, or a non-empty single-quoted span (literal in zsh and bash; an empty `''`
// lets zsh read a following `=` or `~` as the start of the word). An unquoted `=` must follow a plain character
// other than `=` or `:` — zsh expands `=cmd` at the start of a word and, under magic_equal_subst, after `=` or `:`.
const PLAIN = String.raw`[A-Za-z0-9._/:,@+-]|(?<=[A-Za-z0-9._/,@+-])=`;
const QUOTED = String.raw`'[^'\n\r]+'`;
const ARG = `(?:${PLAIN}|${QUOTED})+`;
const ORIGIN_CMD = new RegExp(String.raw`^(?:gated origin|node (?:\./)?\.claude/hooks/origin\.mjs) (?:git|resolve)(?: +${ARG})*$`);
const DENY_LIST = "origin-denied-names.txt";
// Refused anywhere, even inside quotes (AC-18 names them): chaining, redirection, substitution, escapes.
const SHELL_META = /[;&|<>`\n\r\\$]/;

export function bashProblem(command) {
  if (typeof command !== "string") return `use ${cli("origin")}`;
  const cmd = command.trim();
  if (!ORIGIN_CMD.test(cmd) || SHELL_META.test(cmd)) {
    const tool = cli("origin");
    return `use ${tool}: the origin-tracer may only run \`${tool} git …\` or \`${tool} resolve <sha>\`; each argument made of letters, digits and \`._/:,@+-\` (\`=\` only after one of them) or a single-quoted span, and no \`;\`, \`&&\`, \`|\`, \`>\`, \`$(\`, backslash or backtick anywhere`;
  }
  return null;
}

// Beyond the wrapper's exclusions: any `.git` segment (the raw git directory shows every author) and the
// deny-name list itself.
function tracerOnly(raw) {
  const segs = raw.replace(/\\/g, "/").toLowerCase().split("/");
  return segs.includes(".git") || segs[segs.length - 1] === DENY_LIST;
}

function excluded(raw) {
  if (typeof raw !== "string" || raw === "") return false;
  return isExcludedPath(raw) || tracerOnly(raw);
}

// Grep: only `path` and `glob` are paths; `pattern` is the searched text. A Grep/Glob over a directory above
// the state dir (repo root, `.claude`) is allowed: the Grep tool respects .gitignore and the state dir is
// gitignored; a path inside an excluded location is denied.
export function pathProblem(input) {
  const ti = input.tool_input ?? {};
  const cand = input.tool_name === "Grep" ? [ti.path, ti.glob] : [ti.file_path, ti.path, ti.pattern, ti.glob];
  return cand.some(excluded) ? "excluded path: the origin-tracer may not read .env*, the pipeline state directory, key/secret files, .git or the deny-name list" : null;
}

export function decide(input) {
  if (bareAgent(input?.agent_type) !== AGENT) return null;
  const tool = input.tool_name;
  if (tool === "Bash") return bashProblem(input.tool_input?.command);
  if (tool === "Read" || tool === "Grep" || tool === "Glob") return pathProblem(input);
  return null;
}

function main() {
  try {
    const reason = decide(readHookInput());
    if (reason) deny(reason);
  } catch {
    // a broken guard never blocks
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
