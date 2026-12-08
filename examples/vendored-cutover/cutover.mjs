#!/usr/bin/env node
// The mechanical part of moving a project that runs this pipeline vendored
// (.claude/hooks, .claude/agents, the pipeline skills) to the plugin
// (CUTOVER.md). Run from this plugin's checkout, at the tag the project will
// pin, on a worktree of the project with no pipeline item open:
//
//   node examples/vendored-cutover/cutover.mjs <project> [--plan <cutover.json>] [--dry-run] [--allow-untagged]
//
// The plan (cutover.example.json) holds what is the project's own: its
// Stryker configs, the literal edits of files that name the vendored engine,
// the scripts that inline runAsMain, the files that move into .claude/hooks
// and the tests that stay there. It edits files and removes the vendored
// engine; it never commits. Every step checks what it expects to find and
// stops, changing nothing more, when the tree is not the one the plan was
// written for. Prose renames in the project's docs are not done here.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runAsMain } from "../../scripts/run-as-main.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = resolve(HERE, "..", "..");

// What a stryker.config.mjs says when GATED_ENGINE is unset: it fails loud, and
// names the command that works.
export const GATED_ENGINE_UNSET =
  'GATED_ENGINE is not set. Run Stryker through `gated gate-mutate`, or by hand: GATED_ENGINE="$(gated path)" npx stryker run';

// The lines that replace a stryker.config.mjs import of the vendored
// stryker-gate-options.mjs: the same names, loaded through GATED_ENGINE.
export function strykerImport(names) {
  return [
    "// The engine's Stryker options come from the gated-pipeline plugin: GATED_ENGINE is",
    "// set by `gated gate-mutate` (and retire, test-dedupe) on every Stryker it starts.",
    "// By hand: GATED_ENGINE=\"$(gated path)\" npx stryker run",
    "import { pathToFileURL as gatedEngineUrl } from 'node:url';",
    `if (!process.env.GATED_ENGINE) throw new Error(${JSON.stringify(GATED_ENGINE_UNSET)});`,
    `const { ${names} } = await import(gatedEngineUrl(\`\${process.env.GATED_ENGINE}/stryker-gate-options.mjs\`).href);`,
  ].join("\n");
}

// The commit IMPORTED_FROM names: the vendored engine this plugin was imported from.
export function importedFrom(plugin = PLUGIN) {
  const sha = readFileSync(join(plugin, "IMPORTED_FROM"), "utf8").match(/\b[0-9a-f]{40}\b/)?.[0];
  if (!sha) throw new Error(`${join(plugin, "IMPORTED_FROM")} names no commit`);
  return sha;
}

// Why `root`'s vendored pipeline is not the one imported at `sha`, or null when it
// is: .claude/{hooks,agents,skills} identical to `sha`, in HEAD and in the working tree.
export const ENGINE_PATHS = [".claude/hooks", ".claude/agents", ".claude/skills"];
export function engineDrift(root, sha) {
  const git = (a) => spawnSync("git", a, { cwd: root, encoding: "utf8" });
  if (git(["cat-file", "-e", `${sha}^{commit}`]).status !== 0) return `${sha} is not in this repository`;
  for (const [what, a] of [
    ["HEAD", ["diff", "--quiet", sha, "HEAD", "--", ...ENGINE_PATHS]],
    ["the working tree", ["diff", "--quiet", sha, "--", ...ENGINE_PATHS]],
  ]) {
    const r = git(a);
    if (r.status === 1) return `${ENGINE_PATHS.join(", ")} in ${what} differ from ${sha.slice(0, 7)} (git diff ${sha.slice(0, 7)} -- ${ENGINE_PATHS.join(" ")})`;
    if (r.status !== 0) return `git diff failed: ${r.stderr.trim()}`;
  }
  return null;
}

// The commit the snippet pins: a tag can be moved, a commit cannot. The marketplace
// `ref` takes a full commit SHA (Claude Code >= 2.1.324). It is the commit of this
// checkout, which must be the release tag `v<plugin.json version>`; `allowUntagged`
// (--allow-untagged, for trials on a branch) pins the untagged HEAD instead.
export function releaseCommit(plugin = PLUGIN, { allowUntagged = false } = {}) {
  const git = (...a) => spawnSync("git", ["-C", plugin, ...a], { encoding: "utf8" });
  const head = git("rev-parse", "HEAD").stdout.trim();
  if (!/^[0-9a-f]{40}$/.test(head)) throw new Error(`${plugin} is not a git checkout`);
  const version = JSON.parse(readFileSync(join(plugin, ".claude-plugin", "plugin.json"), "utf8")).version;
  const tag = `v${version}`;
  const tagged = git("rev-parse", "-q", "--verify", `refs/tags/${tag}^{commit}`).stdout.trim();
  if (tagged !== head && !allowUntagged) throw new Error(`${plugin} is not at ${tag} (HEAD ${head.slice(0, 7)}${tagged ? `, ${tag} is ${tagged.slice(0, 7)}` : `, no ${tag} tag`}): check out the tag`);
  if (git("status", "--porcelain", "--untracked-files=no").stdout.trim() && !allowUntagged) throw new Error(`${plugin} has uncommitted changes`);
  return head;
}

// The plan of a project: `cutover.json`, every field optional.
//   importedFrom     the commit the project's vendored engine must equal
//                    (default: this plugin's IMPORTED_FROM)
//   config           a gated.config.json to copy to the project root, relative
//                    to the plan; without it the project must have one
//   locale           the language of the project's docs, "en" or "pt-BR"
//                    (default "en"): written to gated.config.json as
//                    `locale`, and the templates below come from that locale
//   strykerConfigs   stryker.config.mjs files whose import of the vendored
//                    stryker-gate-options.mjs loads it through GATED_ENGINE
//   edits            [{ file, from, to }]: literal replacements, each `from`
//                    found exactly once
//   inlineRunAsMain  scripts that import the vendored run-as-main.mjs and also
//                    run where the plugin is not (CI): the helper is inlined
//   moveToHooks      files that use the engine's test kits by relative path:
//                    moved into .claude/hooks, `'../../.claude/hooks/X'` → `'./X'`
//   keptTests        .claude/hooks files that test the project's own content:
//                    they stay and run through `gated hook-tests`
//   templates        docs/templates files replaced by the plugin's, refused if
//                    the project edited one since importedFrom
//                    (default: feature.md, fix.md, hotfix.md, retire.md)
export function readPlan(file) {
  const plan = file ? JSON.parse(readFileSync(file, "utf8")) : {};
  const list = (k) => {
    const v = plan[k] ?? [];
    if (!Array.isArray(v)) throw new Error(`plan: ${k} must be a list`);
    return v;
  };
  const locale = plan.locale ?? "en";
  if (!["en", "pt-BR"].includes(locale)) throw new Error(`plan: locale must be "en" or "pt-BR", not ${JSON.stringify(locale)}`);
  for (const e of list("edits"))
    if (typeof e?.file !== "string" || typeof e.from !== "string" || typeof e.to !== "string") throw new Error("plan: each edit needs file, from and to (texts)");
  return {
    dir: file ? dirname(resolve(file)) : null,
    importedFrom: plan.importedFrom ?? null,
    config: plan.config ?? null,
    locale,
    strykerConfigs: list("strykerConfigs"),
    edits: list("edits"),
    inlineRunAsMain: list("inlineRunAsMain"),
    moveToHooks: list("moveToHooks"),
    keptTests: list("keptTests"),
    templates: plan.templates ?? ["feature.md", "fix.md", "hotfix.md", "retire.md"],
  };
}

const RUN_AS_MAIN = [
  "// True when this module is the one the process was started with (inlined from the",
  "// gated-pipeline engine's run-as-main.mjs: this script also runs where the plugin is not).",
  "import { realpathSync as realpathOfMain } from 'node:fs';",
  "import { fileURLToPath as pathOfMainUrl } from 'node:url';",
  "function runAsMain(argv1, url) {",
  "  if (!argv1) return false;",
  "  try {",
  "    return realpathOfMain(argv1) === realpathOfMain(pathOfMainUrl(url));",
  "  } catch {",
  "    return false;",
  "  }",
  "}",
].join("\n");

function main() {
  const args = process.argv.slice(2);
  const DRY = args.includes("--dry-run");
  const ALLOW_UNTAGGED = args.includes("--allow-untagged");
  const at = args.indexOf("--plan");
  const planFile = at === -1 ? null : args[at + 1];
  const root = resolve(args.find((a, i) => !a.startsWith("--") && (at === -1 || i !== at + 1)) ?? "");
  const log = (m) => process.stdout.write(`${DRY ? "[dry] " : ""}${m}\n`);
  function die(m) {
    process.stderr.write(`cutover: ${m}\n`);
    process.exit(1);
  }
  if (at !== -1 && !planFile) die("--plan needs a file");
  if (!existsSync(join(root, ".claude", "hooks", "wf.mjs"))) die(`${root} has no vendored pipeline (.claude/hooks/wf.mjs)`);
  let plan;
  try {
    plan = readPlan(planFile);
  } catch (e) {
    die(e.message);
  }
  // An item started on the vendored engine cannot continue on the plugin.
  const trees = spawnSync("git", ["worktree", "list", "--porcelain"], { cwd: root, encoding: "utf8" }).stdout.split("\n").filter((l) => l.startsWith("worktree ")).map((l) => l.slice(9));
  for (const d of trees.length ? trees : [root])
    if (existsSync(join(d, ".claude", "state", "current.json"))) die(`a pipeline item is open in ${d}: finish or bail it first`);
  // A change made to the vendored copy since the import would be lost by the cut-over.
  const imported = plan.importedFrom ?? importedFrom();
  {
    const drift = engineDrift(root, imported);
    if (drift) die(`the vendored pipeline is not the one this plugin imported: ${drift}. Port the change to the plugin first.`);
  }
  // The release this cut-over pins, checked before anything is written.
  let sha;
  try {
    sha = releaseCommit(PLUGIN, { allowUntagged: ALLOW_UNTAGGED || DRY });
  } catch (e) {
    die(e.message);
  }
  if (!plan.config && !existsSync(join(root, "gated.config.json"))) die("the project has no gated.config.json and the plan names none (`gated config init` prints a starter)");

  const read = (rel) => readFileSync(join(root, rel), "utf8");
  const write = (rel, text) => {
    if (!DRY) writeFileSync(join(root, rel), text);
  };
  const remove = (rel) => {
    if (!DRY) rmSync(join(root, rel), { recursive: true, force: true });
  };
  function edit(rel, pairs) {
    let text = read(rel);
    for (const [from, to] of pairs) {
      const n = typeof from === "string" ? text.split(from).length - 1 : (text.match(new RegExp(from.source, from.flags.includes("g") ? from.flags : from.flags + "g")) ?? []).length;
      if (n !== 1) die(`${rel}: expected one ${from} and found ${n}`);
      text = typeof to === "string" ? text.replace(from, () => to) : text.replace(from, to);
    }
    write(rel, text);
    log(`edited ${rel}`);
  }

  // 1. gated.config.json.
  if (plan.config) {
    if (!DRY) cpSync(resolve(plan.dir, plan.config), join(root, "gated.config.json"));
    log("added gated.config.json");
  }
  if (plan.locale !== "en") {
    const cfg = JSON.parse(DRY && plan.config ? readFileSync(resolve(plan.dir, plan.config), "utf8") : read("gated.config.json"));
    cfg.locale = plan.locale;
    write("gated.config.json", JSON.stringify(cfg, null, 2) + "\n");
    log(`set locale ${plan.locale} in gated.config.json`);
  }

  // 2. .claude/settings.json: the plugin pinned, its hooks instead of the vendored ones.
  {
    const rel = ".claude/settings.json";
    const settings = JSON.parse(read(rel));
    const snippet = JSON.parse(readFileSync(join(HERE, "settings.snippet.json"), "utf8"));
    if (!settings.hooks) die(`${rel} has no hooks block: already cut over?`);
    delete settings.hooks;
    for (const m of Object.values(snippet.extraKnownMarketplaces)) m.source.ref = sha;
    settings.extraKnownMarketplaces = { ...(settings.extraKnownMarketplaces ?? {}), ...snippet.extraKnownMarketplaces };
    settings.enabledPlugins = { ...(settings.enabledPlugins ?? {}), ...snippet.enabledPlugins };
    const allow = (settings.permissions?.allow ?? []).filter((r) => !r.startsWith("Bash(node .claude/hooks/") && r !== "Bash(node --test .claude/hooks *)");
    settings.permissions = { ...(settings.permissions ?? {}), allow: [...allow, ...snippet.permissions.allow.filter((r) => !allow.includes(r))] };
    // env and the other permissions stay.
    write(rel, JSON.stringify(settings, null, 2) + "\n");
    log(`edited ${rel}: hooks removed, plugin pinned to ${sha}, ${settings.permissions.allow.length} allow rules`);
  }

  // 3. Each stryker.config.mjs loads the engine's options through GATED_ENGINE.
  for (const rel of plan.strykerConfigs)
    edit(rel, [[/^import \{ ([\w, ]+) \} from '(?:\.\.\/)+\.claude\/hooks\/stryker-gate-options\.mjs';$/m, (_, names) => strykerImport(names)]]);

  // 4. The project's own literal edits, then the item templates: the ones the
  // project keeps override the plugin's; taken only while unedited since the import.
  for (const e of plan.edits) edit(e.file, [[e.from, e.to]]);
  for (const t of plan.templates) {
    const rel = `docs/templates/${t}`;
    if (!existsSync(join(root, rel))) continue;
    const then = spawnSync("git", ["show", `${imported}:${rel}`], { cwd: root, encoding: "utf8" });
    if (then.status !== 0 || then.stdout !== read(rel)) die(`${rel} changed since ${imported.slice(0, 7)}: rename its tool mentions by hand`);
  }
  for (const t of plan.templates) {
    if (!existsSync(join(root, "docs", "templates", t))) continue;
    if (!DRY) cpSync(join(PLUGIN, "templates", plan.locale, t), join(root, "docs", "templates", t));
    log(`replaced docs/templates/${t} with the plugin's (${plan.locale})`);
  }

  // 5. Scripts that also run where the plugin is not: runAsMain inlined.
  for (const rel of plan.inlineRunAsMain) edit(rel, [[/^import \{ runAsMain \} from '(?:\.\.\/)+\.claude\/hooks\/run-as-main\.mjs';$/m, () => RUN_AS_MAIN]]);

  // 6. Files that use the engine's test kits by relative path join the project's
  // tests in .claude/hooks.
  const moved = [];
  for (const from of plan.moveToHooks) {
    const name = basename(from);
    const text = read(from).replaceAll("'../../.claude/hooks/", "'./");
    if (/'(?:\.\.\/)+\.claude\/hooks\//.test(text)) die(`${from}: an engine path left after the rewrite`);
    if (!DRY) {
      writeFileSync(join(root, ".claude", "hooks", name), text);
      rmSync(join(root, from));
    }
    moved.push(name);
    log(`moved ${from} → .claude/hooks/${name}`);
  }

  // 7. The vendored engine, its agents and its skills.
  const keep = new Set([...plan.keptTests, ...moved]);
  for (const f of readdirSync(join(root, ".claude", "hooks"))) if (!keep.has(f)) remove(`.claude/hooks/${f}`);
  log(`.claude/hooks keeps ${keep.size} files: ${[...keep].join(", ") || "none"}`);
  for (const a of readdirSync(join(PLUGIN, "agents"))) remove(`.claude/agents/${a}`);
  for (const s of ["feature", "fix", "hotfix", "retire", "heavy-config", "_pipeline"]) remove(`.claude/skills/${s}`);
  remove("scripts/okf-migrate.mjs");
  log("removed the vendored engine, the pipeline agents, the pipeline skills and _pipeline, scripts/okf-migrate.mjs");
}

if (runAsMain(process.argv[1], import.meta.url)) main();
