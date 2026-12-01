#!/usr/bin/env node
import { cli as gcli, cliShort as gcliShort } from "./plugin-root.mjs";
import { bareAgent } from "./plugin-root.mjs";
// guard-heavy — PreToolUse(Bash) rail (fix heavy-step-queue). Inside
// .claude/worktrees/<name>/, the MAIN agent may not start a raw test runner
// (`npm test*`, `npm run test*`, `npx jest|vitest|stryker|playwright`): it
// would run outside the machine-wide heavy-step queue and its memory
// containment. The deny names the queued way to run the same thing.
//
// A subagent (payload with `agent_id`) and the main checkout are never denied,
// except the `pipeline-stage` agent (exact `agent_type`), which plays the main agent's part.
// This is a rail, not a security boundary: `bash -c "npm test"`,
// `node_modules/.bin/jest`, `npm exec`, yarn and pnpm are known ways around it.

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readHookInput } from "./state.mjs";
import { exitAfterFlush } from "./exit-after-flush.mjs";

const WORKTREE = /\/\.claude\/worktrees\/[^/]+(\/|$)/;
const PREFIX = String.raw`(?:\s+--prefix(?:=|\s+)\S+)?`;
const NPM_TEST = new RegExp(String.raw`^npm${PREFIX}\s+(?:test|run\s+test\S*)(?:\s|$)`);
const NPX = new RegExp(String.raw`^npx${PREFIX}\s+(jest|vitest|stryker|playwright)(?:\s|$)`);
const ASSIGN = /^(?:[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|"[^"]*"|\S*)\s+)+/;

// Split a command line into its segments at `&&`, `||`, `;`, `|`, `&` and
// newlines, outside quotes.
export function segments(command) {
  const out = [];
  let cur = "";
  let quote = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      cur += c;
      if (c === "\\" && quote === '"' && i + 1 < command.length) cur += command[++i];
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "\\" && i + 1 < command.length) {
      cur += c + command[++i];
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      cur += c;
      continue;
    }
    if (c === "\n" || c === ";" || c === "|" || c === "&") {
      out.push(cur);
      cur = "";
      if ((c === "|" || c === "&") && command[i + 1] === c) i++;
      continue;
    }
    cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

// The deny reason for one command line, or null when it may run.
// `node [./|/abs/]scripts/e2e/run.mjs`, optionally behind `env` and VAR=value words.
const VAL = String.raw`(?:'[^']*'|"[^"]*"|\S*)`;
const E2E_RUN = new RegExp(String.raw`^(?:env\s+)?((?:[A-Za-z_][A-Za-z0-9_]*=${VAL}\s+)*)node\s+(?:\S*\/)?scripts\/e2e\/run\.mjs(?:\s|$)`);
const CI_WORD = new RegExp(String.raw`(?:^|\s)CI=${VAL}(?=\s|$)`);
// A segment that sets CI for the rest of the line: `export CI=1`, or a bare `CI=1`.
const CI_EXPORT = new RegExp(String.raw`^(?:export\s+(?:[A-Za-z_][A-Za-z0-9_]*=${VAL}\s+)*CI=|CI=${VAL}$)`);

export function denyReason(command) {
  let ciExported = false;
  for (const seg of segments(command)) {
    const run = seg.match(E2E_RUN);
    if (run && (ciExported || CI_WORD.test(` ${run[1]}`))) {
      return (
        `Setting CI on the e2e stack skips the heavy-step queue. Run it as \`node scripts/e2e/run.mjs\` ` +
        `(without CI): the e2e stack enters the queue as kind e2e. Check the queue with \`${gcli("heavy-slot")} status\`.`
      );
    }
    if (CI_EXPORT.test(seg)) ciExported = true;
    const bare = seg.replace(ASSIGN, "");
    const npx = bare.match(NPX);
    let use = null;
    if (npx?.[1] === "stryker") use = `${gcli("wf")} round premutate`;
    else if (npx?.[1] === "playwright") use = "node scripts/e2e/run.mjs";
    else if (npx || NPM_TEST.test(bare)) use = `${gcli("heavy-slot")} run -- ${bare}`;
    if (!use) continue;
    // Only the test segment is suggested: a `cd dir &&` or VAR=value prefix of
    // the original line is NOT carried over, so say so instead of implying it.
    const moved =
      bare !== command.trim()
        ? " (only the test command is shown: the original `cd`/VAR= prefixes are dropped, so pass the package with `npm --prefix <dir>` and repeat any env assignment)"
        : "";
    return (
      `\`${seg}\` would run a test suite outside the heavy-step queue (at most 2 heavy steps per machine, ` +
      `memory-contained). Run it as \`${use}\`${moved}. ` +
      `Check the queue with \`${gcli("heavy-slot")} status\`; never kill a step waiting in it.`
    );
  }
  return null;
}

function main() {
  try {
    const input = readHookInput();
    const command = input?.tool_input?.command;
    const inWorktree = typeof input?.cwd === "string" && WORKTREE.test(input.cwd);
    if (input?.tool_name === "Bash" && (!input.agent_id || bareAgent(input.agent_type) === "pipeline-stage") && inWorktree && typeof command === "string") {
      const reason = denyReason(command);
      if (reason) {
        process.stdout.write(
          JSON.stringify({
            hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
          })
        );
      }
    }
  } catch {
    /* a broken guard never blocks a tool call */
  }
  return exitAfterFlush(0);
}

import { runAsMain } from './run-as-main.mjs';
const mainArgv1 = process.argv[1];
const mainUrl = import.meta.url;
if (runAsMain(mainArgv1, mainUrl)) main();
