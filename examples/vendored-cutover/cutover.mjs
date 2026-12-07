#!/usr/bin/env node
// The mechanical part of Acme's cut-over to the gated-pipeline plugin
// (CUTOVER.md › "What the /fix changes"). Run from this plugin's checkout, at
// the tag Acme pins, on an Acme worktree with no pipeline item open:
//
//   node examples/vendored-cutover/cutover.mjs <gated-root> [--dry-run] [--allow-untagged]
//
// It edits files and removes the vendored engine; it never commits. Every
// step checks what it expects to find and stops, changing nothing more, when
// the tree is not the one it was written for (Acme .claude at 30d0efec3).
// The prose renames (CLAUDE.md, README.md, docs/knowledge) are not done here:
// CUTOVER.md lists them.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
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

// The commit IMPORTED_FROM names: the Acme engine this plugin was imported from.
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

if (runAsMain(process.argv[1], import.meta.url)) main();

function main() {
  const args = process.argv.slice(2);
  const DRY = args.includes("--dry-run");
  const ALLOW_UNTAGGED = args.includes("--allow-untagged");
  const root = resolve(args.find((a) => !a.startsWith("--")) ?? "");
  const log = (m) => process.stdout.write(`${DRY ? "[dry] " : ""}${m}\n`);
  function die(m) {
    process.stderr.write(`cutover: ${m}\n`);
    process.exit(1);
  }
  if (!existsSync(join(root, ".claude", "hooks", "wf.mjs"))) die(`${root} has no vendored pipeline (.claude/hooks/wf.mjs)`);
  // An item started on the vendored engine cannot continue on the plugin.
  const trees = spawnSync("git", ["worktree", "list", "--porcelain"], { cwd: root, encoding: "utf8" }).stdout.split("\n").filter((l) => l.startsWith("worktree ")).map((l) => l.slice(9));
  for (const d of trees.length ? trees : [root])
    if (existsSync(join(d, ".claude", "state", "current.json"))) die(`a pipeline item is open in ${d}: finish or bail it first`);
  // The engine this plugin carries is Acme's at IMPORTED_FROM: a change made to the
  // vendored copy since would be lost by the cut-over.
  {
    const drift = engineDrift(root, importedFrom());
    if (drift) die(`the vendored pipeline is not the one this plugin imported: ${drift}. Port the change to the plugin first.`);
  }
  // The release this cut-over pins, checked before anything is written.
  let sha;
  try {
    sha = releaseCommit(PLUGIN, { allowUntagged: ALLOW_UNTAGGED || DRY });
  } catch (e) {
    die(e.message);
  }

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
      text = text.replace(from, to);
    }
    write(rel, text);
    log(`edited ${rel}`);
  }

  // The tests of the project's own content, one .claude/hooks file name a line
  // in kept-tests.txt beside this script: they stay in .claude/hooks,
  // unchanged, and run through `gated hook-tests`.
  const kept = new Set();
  const keptList = join(HERE, "kept-tests.txt");
  if (existsSync(keptList))
    for (const l of readFileSync(keptList, "utf8").split("\n")) {
      const t = l.replace(/^#.*/, "").trim();
      if (t) kept.add(t);
    }

  // 1. gated.config.json.
  if (!DRY) cpSync(join(HERE, "gated.config.json"), join(root, "gated.config.json"));
  log("added gated.config.json");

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
    // env (CLAUDE_AUTOCOMPACT_PCT_OVERRIDE) and the other permissions stay.
    write(rel, JSON.stringify(settings, null, 2) + "\n");
    log(`edited ${rel}: hooks removed, plugin pinned to ${sha}, ${settings.permissions.allow.length} allow rules`);
  }

  // 3. The six stryker.config.mjs load the engine's options through GATED_ENGINE.
  const STRYKER = ["server", "socket", "frontend", "mobile", "landing", "packages/contracts"];
  for (const pkg of STRYKER) {
    const rel = `${pkg}/stryker.config.mjs`;
    edit(rel, [
      [
        /^import \{ ([\w, ]+) \} from '(?:\.\.\/)+\.claude\/hooks\/stryker-gate-options\.mjs';$/m,
        (_, names) => strykerImport(names),
      ],
      [/\(\.claude\/hooks\/gate-mutate\.mjs\)/, "(`gated gate-mutate`)"],
    ]);
  }
  // Comments naming the vendored path.
  edit("frontend/vitest.stryker.config.mjs", [[".claude/hooks/gate-mutate.mjs", "`gated gate-mutate`"]]);
  edit("landing/vitest.stryker.config.mjs", [[".claude/hooks/gate-mutate.mjs", "`gated gate-mutate`"]]);
  edit("frontend/src/usuario/ConversaPanel.assinatura.test.ts", [["gate-mutate (.claude/hooks/gate-mutate.mjs)", "gate-mutate (`gated gate-mutate`)"]]);
  edit("frontend/src/usuario/assinaturaPrevia.test.ts", [["gate-mutate (.claude/hooks/gate-mutate.mjs)", "gate-mutate (`gated gate-mutate`)"]]);
  edit("packages/contracts/scripts/ensure-built.cjs", [["(`.claude/hooks/packages.mjs`)", "(`gated.config.json`)"]]);
  // The item templates Acme keeps (they override the plugin's) are the ones the plugin
  // imported, naming the tools by vendored path; the plugin's copies are the same text with
  // the tools renamed. Taken only while Acme has not edited them since the import.
  const TEMPLATES = ["feature.md", "fix.md", "hotfix.md", "retire.md"];
  {
    const sha = importedFrom();
    for (const t of TEMPLATES) {
      const rel = `docs/templates/${t}`;
      const then = spawnSync("git", ["show", `${sha}:${rel}`], { cwd: root, encoding: "utf8" });
      if (then.status !== 0 || then.stdout !== read(rel)) die(`${rel} changed since ${sha.slice(0, 7)}: rename its tool mentions by hand (CUTOVER.md step 7)`);
    }
    for (const t of TEMPLATES) {
      if (!DRY) cpSync(join(PLUGIN, "templates", t), join(root, "docs", "templates", t));
      log(`replaced docs/templates/${t} with the plugin's`);
    }
  }
  // The deploy skill Acme keeps names the worktree preparation as a vendored path.
  edit(".claude/skills/deploy-dev/SKILL.md", [["`node .claude/hooks/worktree-env.mjs --prepare`", "`gated worktree-env --prepare`"]]);

  // 4. Project scripts. runAsMain is inlined where the script also runs outside a
  // Claude Code session (find-tested-ancestor runs in GitHub CI); run.mjs keeps
  // the engine's heavy queue and worktree checks, through GATED_ENGINE.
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
  for (const rel of ["scripts/ajuda/capturas.mjs", "scripts/ci/find-tested-ancestor.mjs"])
    edit(rel, [["import { runAsMain } from '../../.claude/hooks/run-as-main.mjs';", RUN_AS_MAIN]]);
  edit("scripts/e2e/run.mjs", [
    [
      'import { withHeavySlot } from "../../.claude/hooks/heavy-slot.mjs";',
      [
        "// The engine's heavy-step queue, worktree checks and state come from the gated-pipeline",
        "// plugin: GATED_ENGINE is set for every command `gated` runs (gate-mechanic's e2e step) and",
        "// by the plugin's SessionStart hook for the Bash tool; CI sets it from a checkout of the",
        "// pinned tag (.github/workflows/development.yml).",
        'import { pathToFileURL as engineUrl } from "node:url";',
        "const ENGINE = process.env.GATED_ENGINE;",
        "if (!ENGINE) {",
        '  console.error("e2e: GATED_ENGINE is not set — run through `gated`, or set it to the plugin\'s scripts directory (`gated path`)");',
        "  process.exit(2);",
        "}",
        "const engine = (m) => import(engineUrl(`${ENGINE}/${m}`).href);",
        'const { withHeavySlot } = await engine("heavy-slot.mjs");',
      ].join("\n"),
    ],
    ['import { checkEnv } from "../../.claude/hooks/worktree-env.mjs";', 'const { checkEnv } = await engine("worktree-env.mjs");'],
    ['import { mainRoot } from "../../.claude/hooks/state.mjs";', 'const { mainRoot } = await engine("state.mjs");'],
    ['"node .claude/hooks/worktree-env.mjs --prepare --replace-stale"', '"gated worktree-env --prepare --replace-stale"'],
    ['"node .claude/hooks/worktree-env.mjs --prepare"', '"gated worktree-env --prepare"'],
  ]);

  // 5. The e2e runner's queue tests use the engine's test kits: they join the
  // project's pipeline tests in .claude/hooks (same depth: REPO is unchanged).
  const E2E_TESTS = ["run-local-signal.test.mjs", "run-queue-env.test.mjs", "run-queue-preempt.test.mjs", "run-queue-same-worktree.test.mjs", "run-queue-signal.test.mjs", "run-queue.test.mjs", "run-signal-grace.test.mjs", "run-queue-kit.mjs"];
  for (const f of E2E_TESTS) {
    const from = `scripts/e2e/${f}`;
    const text = read(from).replaceAll("'../../.claude/hooks/", "'./");
    if (text.includes(".claude/hooks/") && !/join\(REPO, '\.claude', 'hooks'\)/.test(text)) die(`${from}: an engine path left after the rewrite`);
    if (!DRY) {
      writeFileSync(join(root, ".claude", "hooks", f), text);
      rmSync(join(root, from));
    }
    log(`moved ${from} → .claude/hooks/${f}`);
  }

  // 6. The vendored engine, its agents and its skills.
  for (const f of readdirSync(join(root, ".claude", "hooks")))
    if (!kept.has(f) && !E2E_TESTS.includes(f)) remove(`.claude/hooks/${f}`);
  log(`.claude/hooks keeps ${[...kept].length} content tests and ${E2E_TESTS.length} e2e queue files`);
  for (const a of readdirSync(join(PLUGIN, "agents"))) remove(`.claude/agents/${a}`);
  for (const s of ["feature", "fix", "hotfix", "retire", "heavy-config", "_pipeline"]) remove(`.claude/skills/${s}`);
  remove("scripts/okf-migrate.mjs");
  log("removed the vendored engine, the 12 pipeline agents, the 5 pipeline skills and _pipeline, scripts/okf-migrate.mjs");
  log("kept .claude/tools, .claude/test-harness.json, .claude/skills/{deploy-dev,deploy-prod,rollback-prod}, docs/templates");
}
