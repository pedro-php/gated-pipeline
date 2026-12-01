#!/usr/bin/env node
// Runs the engine's test suite.
//
// The suite came from a repository where the engine was vendored into
// .claude/hooks next to its tests, so the tests address the engine, agents,
// protocol and templates by those paths. Rather than rewrite them, this runner
// assembles that layout in a temporary directory (a "mirror",
// suite-mirror.mjs) and runs them there, unchanged. The engine runs vendored
// there (byte-identical behaviour to the old layout); test/plugin/*.test.mjs
// run in place and pin the plugin layout.
//
//   node scripts/run-tests.mjs [name-or-path…] [-- node --test options]
//   GATED_KEEP_MIRROR=1 keeps the mirror and prints its path.
import { spawnSync } from "node:child_process";
import { readdirSync, rmSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { PLUGIN_ROOT } from "./plugin-root.mjs";
import { buildMirror, escapePattern, notRun } from "./suite-mirror.mjs";

const args = process.argv.slice(2);
const cut = args.indexOf("--");
const picked = cut === -1 ? args : args.slice(0, cut);
const opts = cut === -1 ? [] : args.slice(cut + 1);
const at = (...p) => join(PLUGIN_ROOT, ...p);

// Tests that check the content of the repository the engine came from (its
// docs, its apps and their installed tools, its git history) or that failed
// there already: listed in test/not-run.txt, not run. A project runs its own
// copies with `gated hook-tests`.
const { files: SKIP_FILES, tests: SKIP_BY_FILE } = notRun();
const SKIP_TESTS = [...SKIP_BY_FILE.values()].flat();

const mirror = buildMirror();
const hooks = join(mirror, ".claude", "hooks");

const env = { ...process.env };
delete env.NODE_TEST_CONTEXT;
delete env.CLAUDE_PLUGIN_ROOT;
delete env.CLAUDE_PLUGIN_DATA;
delete env.GATED_ENGINE;
env.GATED_DEFAULT_CONFIG = at("test", "fixtures", "gated.config.json");
env.PATH = `${at("bin")}:${env.PATH ?? ""}`;

const all = readdirSync(hooks).filter((f) => f.endsWith(".test.mjs"));
const want = (f) => picked.length === 0 || picked.some((p) => basename(p) === f || basename(p) === `${f}`);
const mirrored = all.filter((f) => want(f) && (picked.length || !SKIP_FILES.has(f))).map((f) => join(".claude", "hooks", f));
const inPlace = readdirSync(at("test", "plugin")).filter((f) => f.endsWith(".test.mjs") && want(f)).map((f) => at("test", "plugin", f));
const unknown = picked.filter((p) => !all.includes(basename(p)) && !inPlace.some((f) => basename(f) === basename(p)));
if (unknown.length) {
  process.stderr.write(`run-tests: no test file named ${unknown.join(", ")}\n`);
  process.exit(2);
}

const skips = process.env.GATED_RUN_ALL ? [] : SKIP_TESTS.map((n) => `--test-skip-pattern=^${escapePattern(n)}$`);
const run = (files, cwd) => (files.length ? spawnSync(process.execPath, ["--test", ...skips, ...opts, ...files], { cwd, env, stdio: "inherit" }).status ?? 1 : 0);
const status = run(mirrored, mirror) || 0;
const pluginStatus = run(inPlace, PLUGIN_ROOT);
if (process.env.GATED_KEEP_MIRROR) process.stderr.write(`mirror: ${resolve(mirror)}\n`);
else rmSync(mirror, { recursive: true, force: true });
process.exit(status || pluginStatus);
