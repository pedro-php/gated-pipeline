// PostToolUse hook for Edit|Write|MultiEdit (fix unlock-by-permission-prompt,
// as changed by pipeline-exemplos-autonomia AC-28). guard-stage allows a
// locked test only to the test-owner, with an unlock request of this session,
// in any permission mode. So a locked-test edit that RAN under those same
// conditions is the test-owner's: record it as an unlock bound to this
// session, with the reason of the request (never anything from the tool
// input), and consume the request. The page lists it. Any other case records
// nothing. Always exits 0 — it reports, never blocks.
//
// What the test-owner wrote also becomes the PROTECTED VERSION of the file
// (AC-44): lock-restore.mjs puts it back after any Bash command that changes
// it. That holds for every edit of the owner — the first, which unlocks, and
// the later ones — and does not depend on the session.

import { bareAgent } from "./plugin-root.mjs";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  readHookInput,
  findRoot,
  readState,
  lockApplies,
  readStateList,
  writeStateList,
  stateDir,
  protectVersion,
  readLockAppends,
  contentSha,
  APPEND_AGENTS,
} from "./state.mjs";
import { exitAfterFlush } from "./exit-after-flush.mjs";

function record(input) {
  if (!["Edit", "Write", "MultiEdit"].includes(input.tool_name)) return;
  const session = typeof input.session_id === "string" ? input.session_id : "";
  const agent = bareAgent(input.agent_type);
  const appender = APPEND_AGENTS.has(agent);
  if (!appender && (!session || agent !== "test-owner")) return;
  const p = input.tool_input?.file_path;
  if (typeof p !== "string" || !p) return;
  const abs = isAbsolute(p) ? p : resolve(input.cwd || ".", p);
  const root = findRoot(dirname(abs));
  const state = readState(root);
  if (!lockApplies(state, root, input.cwd)) return;
  const rel = relative(root, abs).split(sep).join("/");
  if (!(state.testLock.files ?? []).includes(rel)) return;
  if (appender) {
    // Test-redundancy-reduce AC-18: an append guard-stage approved becomes the
    // protected version only when the disk still holds the approved content.
    const sha = contentSha(readFileSync(abs));
    if (readLockAppends(root).some((e) => e.file === rel && e.sha === sha)) protectVersion(root, rel, "append");
    return;
  }
  // guard-stage let this edit run, so it is the owner's: what is on disk now
  // is what a command must never change.
  protectVersion(root, rel, "test-owner");
  const unlocks = readStateList(root, "unlocks.json");
  if (unlocks.some((u) => u?.file === rel && u?.session === session)) return;
  const requests = readStateList(root, "unlock-requests.json");
  const req = requests.find((r) => r?.file === rel && r?.session === session);
  if (!req) return;

  const entry = { file: rel, at: new Date().toISOString(), session, via: "test-owner", reason: req.reason };
  writeStateList(root, "unlocks.json", [...unlocks, entry]);
  mkdirSync(stateDir(root), { recursive: true });
  appendFileSync(join(stateDir(root), "unlock-history.jsonl"), JSON.stringify(entry) + "\n");
  writeStateList(root, "unlock-requests.json", requests.filter((r) => r !== req));
}

try {
  record(readHookInput());
} catch {
  /* recording never fails the tool call */
}
exitAfterFlush(0);
