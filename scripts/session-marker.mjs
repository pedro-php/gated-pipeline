#!/usr/bin/env node
// session-marker — SessionStart hook. Records that the plugin's hooks run in
// this session (plugin-root.mjs › sessionMarkerPath); `wf start` checks it.
// It also exports GATED_ENGINE (plugin-root.mjs › ENGINE_ENV) and puts the
// plugin's cli/ (the `gated` command) first on PATH through CLAUDE_ENV_FILE,
// so every command the Bash tool runs can find the engine and run `gated`.
// Never blocks, never prints.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { mainRoot } from "./state.mjs";
import { CLI_DIR, ENGINE_ENV, SCRIPTS, pluginVersion, sessionMarkerPath, VENDORED } from "./plugin-root.mjs";

const quote = (s) => `'${s.replaceAll("'", "'\\''")}'`;

// `export GATED_ENGINE='<scripts>'` and `export PATH='<cli>':"$PATH"`, each
// appended once to the file Claude Code sources before each Bash tool command
// (a resumed session reuses the file).
function exportEngine(envFile) {
  if (!envFile) return;
  const want = [`export ${ENGINE_ENV}=${quote(SCRIPTS)}`, `export PATH=${quote(CLI_DIR)}:"$PATH"`];
  let had = existsSync(envFile) ? readFileSync(envFile, "utf8") : "";
  const lines = had.split("\n");
  const add = want.filter((l) => !lines.includes(l));
  if (!add.length) return;
  appendFileSync(envFile, (had && !had.endsWith("\n") ? "\n" : "") + add.map((l) => `${l}\n`).join(""));
}

const WEEK = 7 * 24 * 3600 * 1000;

try {
  if (!VENDORED) {
    try {
      exportEngine(process.env.CLAUDE_ENV_FILE);
    } catch {
      /* the Bash tool then lacks GATED_ENGINE and `gated`; `wf start` names the cause */
    }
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
