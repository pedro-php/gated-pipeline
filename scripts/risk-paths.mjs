// Risk axes of a diff (feature pipeline-pl-1-33, PL-1 / PL-2). One list decides
// both the gate tier (`wf.mjs tier`) and whether the light `/hotfix` lane may
// carry a change — so the two can never disagree about what "risky" means.
//
// Path rules are globs over repo-relative paths. Concurrency is not a place in
// the tree but a property of the code, so it is read from the changed file.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { classifyPath, baseOf } from "./state.mjs";
import { entryOf, hookRegistry, loadPackages } from "./packages.mjs";
import { loadConfig } from "./config.mjs";
import { engineProject } from "./plugin-root.mjs";

// Order is the order axes are reported in. These globs hold anywhere in the
// tree; the paths that belong to one package (the server's Prisma schema, the
// socket's source…) live in its registry entry (packages.mjs › riskAxes,
// relative to the package) — fix hooks-package-contracts.
// The axes, their path globs, and the content tokens come from the project's
// gated.config.json (config.mjs › DEFAULTS when it has none). RISK_AXES is
// the list of the project this process serves.
const axesOf = (root) => loadConfig(root).riskAxes;
export const RISK_AXES = axesOf(engineProject());
const CONCURRENCY_OF = (root) => loadConfig(root).concurrency;
const PERMS_CONTENT_OF = (root) => loadConfig(root).permsContent;
const permsByContent = (f, entry) => Boolean(entry?.permsByContent) && f.startsWith(`${entry.dir}/src/`);

// Axes a set of changed files touches. `readFile(rel)` returns the file's
// current text (or null when it was deleted); injected so tests need no disk.
// `registry`: the entries of packages.mjs (default: this hook's own repo).
export function riskAxes(files, readFile, registry = hookRegistry()) {
  const hit = new Set();
  const project = engineProject();
  const AXES = axesOf(project);
  const CONCURRENCY = CONCURRENCY_OF(project);
  const PERMS_CONTENT = PERMS_CONTENT_OF(project);
  for (const f of files) {
    for (const [axis, patterns] of AXES) {
      if (patterns.some((p) => p.test(f))) hit.add(axis);
    }
    const entry = entryOf(f, registry);
    const rel = entry ? f.slice(entry.dir.length + 1) : null;
    for (const [axis, re] of entry?.riskAxes ?? []) if (re.test(rel)) hit.add(axis);
    const text = readFile(f);
    // Content axes of an entry (packages.mjs › contentAxes) read src-class
    // files only: a test, mock or setup file may name a device module freely.
    if (text && entry?.contentAxes?.length && classifyPath("/", f) === "src")
      for (const [axis, re] of entry.contentAxes) if (re.test(text)) hit.add(axis);
    if (text && CONCURRENCY.some((p) => p.test(text))) hit.add("concurrency");
    if (text && permsByContent(f, entry) && PERMS_CONTENT.some((p) => p.test(text))) hit.add("perms");
  }
  const order = [...AXES.map(([a]) => a), "concurrency"];
  return order.filter((a) => hit.has(a));
}

export function tierFor(axes) {
  return axes.length ? "full" : "reduced";
}

// Files the item changed: committed since it forked from `base`, plus
// uncommitted and untracked. `.claude/state/` is never part of a change.
// A rename is a deletion and an addition (`--no-renames`): the old path is a
// file the item changed too — a renamed `*.repository.ts` still runs test:db
// (fix gate-followups, AC-1: deleted files count).
export function changedFiles(root, base = baseOf(root)) {
  const git = (args) => {
    const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    return r.status === 0 ? r.stdout : "";
  };
  const mergeBase = git(["merge-base", "HEAD", base]).trim();
  const files = new Set();
  const add = (out) =>
    out
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .forEach((f) => files.add(f));
  // `--ignore-submodules=dirty`: a submodule's own edits are read by
  // submoduleChanges (fork config disarmed), never by the parent's git.
  const noDirty = "--ignore-submodules=dirty";
  if (mergeBase) add(git(["diff", "--no-renames", noDirty, "--name-only", mergeBase]));
  add(git(["diff", "--no-renames", noDirty, "--name-only", "HEAD"]));
  add(git(["ls-files", "--others", "--exclude-standard"]));
  const links = gitlinkPaths(root);
  if (links.length) {
    for (const f of [...files]) if (links.some((l) => f.startsWith(`${l}/`))) files.delete(f);
    submoduleChanges(root, base).forEach((f) => files.add(f));
  }
  return [...files].filter((f) => !f.startsWith(".claude/state/")).sort();
}

// Every git command run inside a fork's checkout disarms its own config: no
// fsmonitor, no hooks — the fork's config must not execute anything on the
// host (fix gate-runs-go-submodule, R-4).
export const SUB_GIT_FLAGS = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"];

// Default git runner: (args, { cwd, env }) → { status, stdout }.
export function runGit(args, { cwd, env } = {}) {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: env ? { ...process.env, ...env } : process.env,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: r.status, stdout: r.stdout ?? "" };
}

/**
 * forkGit(cwd, { run, pre, env }) → (args, extraEnv?) => { status, stdout }:
 * the one runner of git inside a fork (R-4). Past fsmonitor and hooks, the
 * fork's config runs host programs from a status or a diff too: the
 * `filter.<x>.clean`/`smudge`/`process` its attributes name, a
 * `diff.<x>.textconv` or `diff.<x>.command`. Every call carries SUB_GIT_FLAGS
 * (then `pre`, e.g. `--git-dir`/`--work-tree`), every filter driver the config
 * names is blanked through GIT_CONFIG_* (a `-c` would split a driver name
 * holding `=`) and a `diff` never runs textconv nor an external diff.
 * `run` is the injectable runner (runGit's shape); the config is read once,
 * on the first call, through the same runner.
 */
export function forkGit(cwd, { run = runGit, pre = [], env = {} } = {}) {
  const call = (args, extra) => run([...SUB_GIT_FLAGS, ...pre, ...args], { cwd, env: { ...env, ...extra } });
  let disarm = null;
  return (args, extra = {}) => {
    disarm ??= filterOverrides(call(["config", "-z", "--name-only", "--get-regexp", "^filter\\."], {}));
    return call(withoutDiffDrivers(args), { ...disarm, ...extra });
  };
}

// The GIT_CONFIG_* env that blanks every filter driver a `config -z
// --name-only` listing names (an empty command is no filter to git).
function filterOverrides(listing) {
  const names = new Set();
  if (listing.status === 0) {
    for (const key of nulList(listing.stdout)) {
      const name = key.slice("filter.".length, key.lastIndexOf("."));
      if (name) names.add(name);
    }
  }
  const pairs = [...names].flatMap((n) => [
    [`filter.${n}.clean`, ""],
    [`filter.${n}.smudge`, ""],
    [`filter.${n}.process`, ""],
    [`filter.${n}.required`, "false"],
  ]);
  if (!pairs.length) return {};
  const first = Number.parseInt(process.env.GIT_CONFIG_COUNT ?? "", 10) || 0;
  const env = { GIT_CONFIG_COUNT: String(first + pairs.length) };
  pairs.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${first + i}`] = key;
    env[`GIT_CONFIG_VALUE_${first + i}`] = value;
  });
  return env;
}

// `diff` (after any `-c k=v` pairs) gets --no-textconv --no-ext-diff, and
// --ignore-submodules=dirty: a nested submodule (of the Go fork) counts by the
// commit it points at, never by its work tree — reading that would run a
// status inside it, under ITS own config, whose filters this runner never
// read (fix gate-runs-go-submodule round 2, R-4). On the command line, so no
// `diff.ignoreSubmodules` nor `submodule.<x>.ignore` of the fork overrides it.
const DIFF_DISARMED = ["--no-textconv", "--no-ext-diff", "--ignore-submodules=dirty"];
function withoutDiffDrivers(args) {
  let at = 0;
  while (args[at] === "-c") at += 2;
  return args[at] === "diff" ? [...args.slice(0, at + 1), ...DIFF_DISARMED, ...args.slice(at + 1)] : args;
}

// The submodule paths (gitlinks, mode 160000) of the parent's index.
function gitlinkPaths(root) {
  const r = runGit(["ls-files", "-s", "-z"], { cwd: root });
  if (r.status !== 0) return [];
  return r.stdout
    .split("\0")
    .filter((l) => l.startsWith("160000 "))
    .map((l) => l.slice(l.indexOf("\t") + 1))
    .sort();
}

const nulList = (out) => out.split("\0").filter(Boolean);

/**
 * submoduleChanges(root, base) → string[]: sorted, unique `<submodule>/...`
 * paths changed inside each submodule (gitlink diff base→HEAD, uncommitted,
 * untracked outside its .gitignore) plus the gitlink path itself when it
 * changed against the base. Unreadable (no git, empty, commit absent) → no
 * inner file; the reason is re-derived by goPreconditions (gate-mechanic.mjs).
 * A nested submodule is not expanded: its path is one entry.
 */
export function submoduleChanges(root, base = baseOf(root)) {
  const out = new Set();
  const mergeBase = runGit(["merge-base", "HEAD", base], { cwd: root }).stdout.trim();
  for (const path of gitlinkPaths(root)) {
    const dir = join(root, path);
    if (!existsSync(join(dir, ".git"))) continue;
    const inSub = forkGit(dir);
    const add = (r) => {
      if (r.status === 0) nulList(r.stdout).forEach((f) => out.add(`${path}/${f}`));
    };
    const tree = mergeBase ? runGit(["ls-tree", mergeBase, "--", path], { cwd: root }).stdout : "";
    const baseSha = /^160000 commit ([0-9a-f]+)\t/.exec(tree)?.[1];
    if (baseSha) add(inSub(["diff", "--no-renames", "--name-only", "-z", baseSha, "HEAD"]));
    add(inSub(["diff", "--no-renames", "--name-only", "-z", "HEAD"]));
    add(inSub(["ls-files", "-z", "--others", "--exclude-standard"]));
    if (mergeBase && gitlinkMoved(root, mergeBase, path)) out.add(path);
  }
  return [...out].sort();
}

// The gitlink moved against the base: its committed pointer, or the submodule's
// own HEAD when it was advanced and not yet recorded.
function gitlinkMoved(root, mergeBase, path) {
  const diff = (...rest) =>
    runGit(["diff", "--no-renames", "--ignore-submodules=dirty", "--name-only", mergeBase, ...rest, "--", path], { cwd: root });
  return [diff(), diff("HEAD")].some((r) => r.status === 0 && r.stdout.trim() !== "");
}

export function fileReader(root) {
  return (rel) => {
    const abs = join(root, rel);
    try {
      return existsSync(abs) ? readFileSync(abs, "utf8") : null;
    } catch {
      return null;
    }
  };
}

// The whole computation for a tree: files, axes, tier.
export function tierOf(root, base = baseOf(root)) {
  const files = changedFiles(root, base);
  const axes = riskAxes(files, fileReader(root), loadPackages(root).entries);
  return { tier: tierFor(axes), axes, files };
}
