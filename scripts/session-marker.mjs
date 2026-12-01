#!/usr/bin/env node
// session-marker — SessionStart hook. Records that the plugin's hooks run in
// this session (plugin-root.mjs › sessionMarkerPath); `wf start` checks it.
// Never blocks, never prints.
import { mkdirSync, readFileSync, writeFileSync, readdirSync, statSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { mainRoot } from "./state.mjs";
import { pluginVersion, sessionMarkerPath, VENDORED } from "./plugin-root.mjs";

const WEEK = 7 * 24 * 3600 * 1000;

try {
  if (!VENDORED) {
    const input = JSON.parse(readFileSync(0, "utf8") || "{}");
    const id = input.session_id;
    if (typeof id === "string" && id) {
      const file = sessionMarkerPath(mainRoot(input.cwd || process.cwd()), id);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify({ session: id, version: pluginVersion(), source: input.source ?? null, at: new Date().toISOString() }) + "\n");
      // Markers older than a week belong to sessions long gone.
      const dir = dirname(file);
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        try {
          if (Date.now() - statSync(p).mtimeMs > WEEK) rmSync(p, { force: true });
        } catch {
          /* raced with another session's cleanup */
        }
      }
    }
  }
} catch {
  /* a marker that cannot be written makes `wf start` refuse, with the reason */
}
