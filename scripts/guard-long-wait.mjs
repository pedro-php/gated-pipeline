#!/usr/bin/env node
// guard-long-wait — PreToolUse(Bash) rail. A subagent's foreground Bash call with a
// `timeout` above 178000 ms is denied: the harness moves a foreground call to the background
// at 180 s, so a wait that long never returns its result. The decision never reads the command text.
// A broken guard never blocks a tool call.

import { cli as gcli, cliShort as gcliShort } from "./plugin-root.mjs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readHookInput } from "./state.mjs";
import { exitAfterFlush } from "./exit-after-flush.mjs";

const LIMIT_MS = 178000;

const REASON =
  `A subagent's foreground Bash call may not set a timeout above ${LIMIT_MS} ms: the harness moves a foreground call to the background at 180 s. ` +
  `To wait for a worker run \`${gcli("test-output")} wait-agent <transcript file>\` with the Bash tool \`timeout: ${LIMIT_MS}\` (exit 124 = still running: wait again); it reads only a worker's transcript. ` +
  `A long command goes with \`run_in_background: true\` and \`TEST_TAG=<tag>\` in front, then \`${gcli("test-output")} wait --tag <tag>\` ` +
  `with a Bash timeout of at most ${LIMIT_MS} ms (exit 124 = still running: wait again with the same tag).`;

export function shouldDeny(input) {
  if (input?.tool_name !== "Bash") return false;
  const agent = input.agent_id;
  if (typeof agent !== "string" || agent === "") return false;
  const ti = input.tool_input;
  if (!ti || typeof ti !== "object") return false;
  if (ti.run_in_background === true) return false;
  return typeof ti.timeout === "number" && Number.isFinite(ti.timeout) && ti.timeout > LIMIT_MS;
}

function main() {
  try {
    const input = readHookInput();
    if (shouldDeny(input)) {
      process.stdout.write(
        JSON.stringify({
          hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: REASON },
        })
      );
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
