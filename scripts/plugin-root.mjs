// The three roots of the plugin, in one place.
//
//   code     SCRIPTS / PLUGIN_ROOT — where this engine, its protocol, agents
//            and default templates live. In an installed plugin that is the
//            plugin cache (~/.claude/plugins/cache/…/<version>/), which is not
//            a git repository and changes on every update: never put state
//            there. Derived from this file, because CLAUDE_PLUGIN_ROOT exists
//            only in hook processes, not in commands the Bash tool runs.
//   project  the tree the session works in (state.mjs › findRoot): state,
//            gated.config.json, docs, specs. Keyed off the cwd, never off
//            this file.
//   data     CLAUDE_PLUGIN_DATA — machine-wide, survives updates, deleted on
//            uninstall. Caches only; per-item state never goes there.
//
// Kept flat in scripts/ (no lib/ folder) so a copy of the scripts directory
// is a complete engine: the test harness copies it into throwaway repos.

import { dirname, join, basename, resolve } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";

export const SCRIPTS = dirname(fileURLToPath(import.meta.url));
export const PLUGIN_ROOT = dirname(SCRIPTS);
export const PLUGIN_NAME = "gated-pipeline";
// Where the `gated` command lives; session-marker puts it on the Bash PATH.
export const CLI_DIR = join(PLUGIN_ROOT, "cli");

// GATED_ENGINE: the absolute path of this engine's scripts directory, for
// project code that imports an engine module (a stryker.config.mjs loading
// stryker-gate-options.mjs, a project script, a project's own pipeline tests).
// The plugin cache path changes with every version, so a project never writes
// it down: it reads the variable, which is set
//   - by cli/gated for every tool it runs (and so for their children: the
//     commands gate-mechanic runs, Stryker under gate-mutate);
//   - by the Stryker runs of gate-mutate, retire and test-dedupe (engineEnv),
//     however they were started;
//   - by the SessionStart hook (session-marker) through CLAUDE_ENV_FILE, for
//     every command the Bash tool runs;
//   - by hand outside Claude Code: `gated path` prints it, or a checkout of the
//     pinned tag gives `<checkout>/scripts` (CI).
// Import with `await import(pathToFileURL(join(process.env.GATED_ENGINE, "<module>.mjs")).href)`.
export const ENGINE_ENV = "GATED_ENGINE";
export const engineEnv = () => ({ [ENGINE_ENV]: SCRIPTS });

// The absolute path of engine script `name` (with or without `.mjs`).
export function scriptPath(name) {
  return join(SCRIPTS, name.endsWith(".mjs") ? name : `${name}.mjs`);
}

// The command line that runs engine script `name` from a shell the engine
// itself spawns (a hook rewrite, a systemd unit, a gate step). Absolute, so it
// does not depend on `gated` being on the PATH of a login shell.
export function nodeCommand(name) {
  return `node ${scriptPath(name)}`;
}

// Whether a shell word names engine script `name`: the absolute path of this
// engine, any `…/scripts/<name>` or `…/.claude/hooks/<name>` (the layout this
// plugin was extracted from, still how a vendored copy sits in a repo).
export function namesScript(word, name) {
  const file = name.endsWith(".mjs") ? name : `${name}.mjs`;
  return (
    word === join(SCRIPTS, file) ||
    word === `.claude/hooks/${file}` ||
    word.endsWith(`/.claude/hooks/${file}`) ||
    word.endsWith(`/scripts/${file}`)
  );
}

// True when this engine runs from a copy that sits inside a project at
// `<project>/.claude/hooks` (the pre-plugin layout, and the test harness).
export const VENDORED = basename(SCRIPTS) === "hooks" && basename(PLUGIN_ROOT) === ".claude";

// Where the protocol slices, the agent definitions and the default templates
// live: next to the scripts.
export const PROTOCOL_DIR = join(PLUGIN_ROOT, "protocol");
export const AGENTS_DIR = join(PLUGIN_ROOT, "agents");
export const TEMPLATES_DIR = join(PLUGIN_ROOT, "templates");

// Machine-wide data directory. CLAUDE_PLUGIN_DATA is set for hooks; a command
// run by the Bash tool does not have it, so derive the documented location.
export function dataRoot() {
  return process.env.CLAUDE_PLUGIN_DATA || join(homedir(), ".claude", "plugins", "data", `${PLUGIN_NAME}-pedro-php-gated`);
}

// Directories the model must never write: the engine it is judged by, every
// installed plugin, and the plugin's data.
export function protectedRoots() {
  const roots = [PLUGIN_ROOT, join(homedir(), ".claude", "plugins"), dataRoot()];
  return VENDORED ? roots.filter((r) => r !== PLUGIN_ROOT) : roots;
}

// Plugin agents register as `gated-pipeline:<name>`. Hooks compare by the bare
// name; when running as a plugin only the prefixed form counts, so a project
// agent that happens to be called `test-owner` cannot pass for this one.
const PREFIX = `${PLUGIN_NAME}:`;
export function bareAgent(type) {
  const t = typeof type === "string" ? type : "";
  if (t.startsWith(PREFIX)) return t.slice(PREFIX.length);
  return VENDORED ? t : t.includes(":") ? t : `project:${t}`;
}
export const agentType = (name) => (VENDORED ? name : `${PREFIX}${name}`);

// The command the engine writes for a shell to run script `name`: relative to
// the project in a vendored copy (the project holds the scripts), absolute in
// the plugin.
export function engineCommand(name) {
  const file = name.endsWith(".mjs") ? name : `${name}.mjs`;
  return VENDORED ? `node .claude/hooks/${file}` : nodeCommand(file);
}

// The project tree that holds `start`: the nearest directory with a `.claude`
// folder, never the home directory (~/.claude is Claude Code's own config,
// not a project); without one, the git top level; else `start` itself.
export function findProjectRoot(startDir) {
  const start = resolve(startDir || process.cwd());
  const home = resolve(homedir());
  let dir = start;
  while (true) {
    if (dir !== home && existsSync(join(dir, ".claude"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const r = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: start, encoding: "utf8" });
  const top = r.status === 0 ? r.stdout.trim() : "";
  return top || start;
}

// The project this engine serves when nothing names one: the repository that
// holds a vendored copy, else the tree of the current directory.
export function engineProject() {
  return VENDORED ? dirname(PLUGIN_ROOT) : findProjectRoot(process.cwd());
}

// The file of engine script `name` to spawn for project `root`: a vendored
// engine runs the copy inside that tree; the plugin runs its own.
export function engineScript(root, name) {
  const file = name.endsWith(".mjs") ? name : `${name}.mjs`;
  return VENDORED ? join(root, ".claude", "hooks", file) : join(SCRIPTS, file);
}

// How text the engine shows the model names a tool: `gated <tool>` when this
// is the plugin (cli/gated is on the Bash PATH), the script path in a vendored
// copy. `cliShort` is the short form prose uses (`wf.mjs stage …`).
export function cli(name) {
  return VENDORED ? `node .claude/hooks/${name}.mjs` : `gated ${name}`;
}
export function cliShort(name) {
  return VENDORED ? `${name}.mjs` : `gated ${name}`;
}

// The template `name` (`feature.md`, `artifact-page.html`…) for project
// `root` in locale `loc` (locale.mjs): the project's own
// docs/templates/<name> wins; the plugin's default for the locale,
// templates/<loc>/<name>, fills in when the project has none. A vendored copy
// has no defaults.
export function templatePath(root, name, loc) {
  const own = join(root, "docs", "templates", name);
  if (VENDORED || existsSync(own)) return own;
  return join(TEMPLATES_DIR, loc, name);
}

// The bare name of an agent type as a transcript records it (token
// accounting: no trust decision rides on it).
export const stripAgentPrefix = (type) => (typeof type === "string" && type.startsWith(PREFIX) ? type.slice(PREFIX.length) : type);

// This plugin's version, from its manifest ("" when unreadable).
export function pluginVersion() {
  try {
    return String(JSON.parse(readFileSync(join(PLUGIN_ROOT, ".claude-plugin", "plugin.json"), "utf8")).version ?? "");
  } catch {
    return "";
  }
}

// The marker the plugin's SessionStart hook leaves for session `id`, under the
// main checkout of the project (a worktree session finds it too). `wf start`
// refuses without it: plugin hooks that never ran (a managed
// allowManagedHooksOnly, a broken install) would leave a pipeline with no
// guards and nothing to say so.
export function sessionMarkerPath(mainRootDir, id) {
  return join(mainRootDir, ".claude", "state", "plugin-sessions", `${String(id).replace(/[^\w.-]/g, "_")}.json`);
}

// Whether project `root` keeps an OKF knowledge bundle the pipeline checks
// (docs/index.md, regenerated by the project's scripts/okf-migrate.mjs). The
// vendored engine always looked; under the plugin a project opts in with
// `"okf": true` in gated.config.json — a docs/index.md alone is common and
// does not make a project OKF.
export function okfEnabled(root) {
  if (VENDORED) return true;
  try {
    return JSON.parse(readFileSync(join(root, "gated.config.json"), "utf8"))?.okf === true;
  } catch {
    return false;
  }
}

// The OKF migration: a project script of the vendored layout
// (<root>/scripts/okf-migrate.mjs), a public tool of the plugin.
export const okfMigrateScript = (root) => (VENDORED ? join(root, "scripts", "okf-migrate.mjs") : scriptPath("okf-migrate"));
export const okfMigrateCli = () => (VENDORED ? "node scripts/okf-migrate.mjs" : "gated okf-migrate");
