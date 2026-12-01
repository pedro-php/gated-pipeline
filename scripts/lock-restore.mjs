// PostToolUse hook of Bash (feature pipeline-exemplos-autonomia, AC-44).
// guard-stage no longer denies a Bash command because of the test lock: a list
// of "commands that write a test" is never complete. Instead, after the
// command, every locked test it changed or deleted goes back to its protected
// version (state.mjs › restoreLocked): the last content the test-owner wrote
// with Edit/Write, and the lock's restore reference while the owner never
// touched the file. An unlock opens nothing here, whatever the session or the
// agent that ran the command, and neither does content that equals what
// `development` holds (AC-44.m). Only a PENDING unlock request makes this pass
// skip its file (AC-44.r): the owner may have just written it, and
// unlock-record has not recorded that yet. A file outside the lock is never
// touched — a renamed test is recreated and its new name stays. A locked test
// the approved spec retires (`- **Remove** `<path>` — <reason>` in
// `## Regras`, fingerprint unchanged) stays deleted (fix a1-a2-follow-ups AC-3).
//
// Works the same for a subagent's Bash. Always exits 0; prints
// `additionalContext` only when it restored, or failed to restore, something,
// and logs each file in .claude/state/test-lock.log.

import { cli as gcli, cliShort as gcliShort } from "./plugin-root.mjs";
import { readHookInput, findRoot, readState, lockApplies, restoreLocked } from "./state.mjs";
import { exitAfterFlush } from "./exit-after-flush.mjs";

function restore(input) {
  if (input.tool_name !== "Bash") return null;
  const root = findRoot(input.cwd || process.cwd());
  const state = readState(root);
  if (!lockApplies(state, root, input.cwd)) return null;
  const result = restoreLocked(root, state);
  if (!result) return null;
  const { restored, failed } = result;
  if (!restored.length && !failed.length) return null;
  const parts = [];
  if (restored.length)
    parts.push(
      `lock-restore: the command changed locked test(s) ${restored.join(", ")} — restored to the protected version (what the test-owner last wrote, or what the lock photographed). ` +
        `Tests are read-only now; to change one, run \`${gcli("wf")} unlock-request <file> "<why>"\` and have the test-owner agent edit it.`
    );
  if (failed.length)
    parts.push(
      `lock-restore: locked test(s) ${failed.join(", ")} differ from the protected version and could NOT be restored (not writable, unreadable, or now a directory) — ` +
        "they are still changed on disk; put them back before going on."
    );
  return parts.join(" ");
}

let context = null;
try {
  context = restore(readHookInput());
} catch {
  /* restoring never fails the tool call */
}
if (context) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: context } }));
exitAfterFlush(0);
