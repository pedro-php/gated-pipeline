#!/usr/bin/env node
// hook-tests — runs a project's own pipeline tests: `gated hook-tests [file…]`.
//
// A project that ran this pipeline vendored kept tests in .claude/hooks that
// check its own content against the pipeline (its CLAUDE.md wording, its
// Stryker pins and configs, its docs). They import the engine and its test
// kits by relative path and read <repo>/.claude/skills/_pipeline, so they keep
// running unchanged in the layout they were written for: suite-mirror.mjs
// builds it in a temporary directory, a checkout of the project (a detached git
// worktree of HEAD plus the uncommitted changes, node_modules and builds
// linked) with this engine (vendored there), its test kits, agents and
// protocol under .claude beside the project's own .claude/hooks files.
//
//   gated hook-tests                    every *.test.mjs of <project>/.claude/hooks
//   gated hook-tests a.test.mjs …       those files only
//   gated hook-tests … -- <node --test options>
//
// A project file named like one of this plugin's test files is the project's
// copy of it: only the tests test/not-run.txt lists for that file run (the
// ones about the project's content); the rest are the engine's and run in the
// plugin's own suite. A file the list names whole, or a name the plugin has no
// test of, runs whole. Exit: node --test's (0 all passed), 2 bad arguments.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { PLUGIN_ROOT, findProjectRoot } from "./plugin-root.mjs";
import { buildMirror, escapePattern, notRun, removeMirror } from "./suite-mirror.mjs";
import { runAsMain } from "./run-as-main.mjs";

// Which project test files run, and which of them only by name:
// [{ file, names: null | [test names] }].
export function plan(projectFiles, pluginFiles, list = notRun()) {
  return projectFiles.map((file) => {
    if (list.files.has(file) || !pluginFiles.has(file)) return { file, names: null };
    return { file, names: list.tests.get(file) ?? [] };
  });
}

function main(argv) {
  const cut = argv.indexOf("--");
  const picked = cut === -1 ? argv : argv.slice(0, cut);
  const opts = cut === -1 ? [] : argv.slice(cut + 1);
  const project = findProjectRoot(process.cwd());
  const dir = join(project, ".claude", "hooks");
  const own = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".test.mjs")) : [];
  const files = picked.length ? picked.map((p) => basename(p)) : own;
  const missing = files.filter((f) => !own.includes(f));
  if (missing.length) {
    process.stderr.write(`hook-tests: no ${missing.join(", ")} in ${dir}\n`);
    return 2;
  }
  if (!files.length) {
    process.stdout.write(`hook-tests: no *.test.mjs in ${dir}\n`);
    return 0;
  }
  const pluginFiles = new Set(readdirSync(join(PLUGIN_ROOT, "test")).filter((f) => f.endsWith(".test.mjs")));
  const runs = plan(files, pluginFiles);
  const mirror = buildMirror({ project });
  const env = { ...process.env, GATED_ENGINE: join(mirror, ".claude", "hooks") };
  for (const k of ["NODE_TEST_CONTEXT", "CLAUDE_PLUGIN_ROOT", "CLAUDE_PLUGIN_DATA", "GATED_DEFAULT_CONFIG"]) delete env[k];
  // The vendored engine these tests were written against had the project's
  // registry built in; the fixture repos they make have no gated.config.json,
  // so they take the project's.
  const config = join(project, "gated.config.json");
  if (existsSync(config)) env.GATED_DEFAULT_CONFIG = config;
  const node = (args) => spawnSync(process.execPath, ["--test", ...opts, ...args], { cwd: mirror, env, stdio: "inherit" }).status ?? 1;
  let status = 0;
  try {
    const whole = runs.filter((r) => r.names === null).map((r) => join(".claude", "hooks", r.file));
    if (whole.length) status = node(whole) || status;
    for (const r of runs.filter((x) => x.names !== null)) {
      if (!r.names.length) {
        process.stdout.write(`hook-tests: ${r.file} — the plugin runs every test of it; none is the project's\n`);
        continue;
      }
      status = node([...r.names.map((n) => `--test-name-pattern=^${escapePattern(n)}$`), join(".claude", "hooks", r.file)]) || status;
    }
  } finally {
    if (process.env.GATED_KEEP_MIRROR) process.stderr.write(`mirror: ${mirror}\n`);
    else removeMirror(mirror, project);
  }
  return status;
}

if (runAsMain(process.argv[1], import.meta.url)) process.exit(main(process.argv.slice(2)));
