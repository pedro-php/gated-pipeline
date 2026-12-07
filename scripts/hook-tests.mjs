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
// Every file runs whole. Exit: node --test's (0 all passed), 2 bad arguments.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { findProjectRoot } from "./plugin-root.mjs";
import { buildMirror, removeMirror } from "./suite-mirror.mjs";
import { runAsMain } from "./run-as-main.mjs";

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
  const mirror = buildMirror({ project });
  const env = { ...process.env, GATED_ENGINE: join(mirror, ".claude", "hooks") };
  for (const k of ["NODE_TEST_CONTEXT", "CLAUDE_PLUGIN_ROOT", "CLAUDE_PLUGIN_DATA", "GATED_DEFAULT_CONFIG"]) delete env[k];
  // The vendored engine these tests were written against had the project's
  // registry built in; the fixture repos they make have no gated.config.json,
  // so they take the project's.
  const config = join(project, "gated.config.json");
  if (existsSync(config)) env.GATED_DEFAULT_CONFIG = config;
  let status = 1;
  try {
    const paths = files.map((f) => join(".claude", "hooks", f));
    status = spawnSync(process.execPath, ["--test", ...opts, ...paths], { cwd: mirror, env, stdio: "inherit" }).status ?? 1;
  } finally {
    if (process.env.GATED_KEEP_MIRROR) process.stderr.write(`mirror: ${mirror}\n`);
    else removeMirror(mirror, project);
  }
  return status;
}

if (runAsMain(process.argv[1], import.meta.url)) process.exit(main(process.argv.slice(2)));
