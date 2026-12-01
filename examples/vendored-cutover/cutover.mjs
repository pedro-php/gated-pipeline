#!/usr/bin/env node
// The mechanical part of Acme's cut-over to the gated-pipeline plugin
// (CUTOVER.md › "What the /fix changes"). Run from this plugin's checkout, at
// the tag Acme pins, on an Acme worktree with no pipeline item open:
//
//   node examples/vendored-cutover/cutover.mjs <gated-root> [--dry-run]
//
// It edits files and removes the vendored engine; it never commits. Every
// step checks what it expects to find and stops, changing nothing more, when
// the tree is not the one it was written for (Acme .claude at 9440fc4).
// The prose renames (CLAUDE.md, README.md, docs/knowledge) are not done here:
// CUTOVER.md lists them.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = resolve(HERE, "..", "..");
const args = process.argv.slice(2);
const DRY = args.includes("--dry-run");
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

// The tests of Acme's own content (test/not-run.txt of the plugin): they stay
// in .claude/hooks, unchanged, and run through `gated hook-tests`.
const kept = new Set();
for (const l of readFileSync(join(PLUGIN, "test", "not-run.txt"), "utf8").split("\n")) {
  const t = l.replace(/^#.*/, "").trim();
  if (t) kept.add(t.split(" :: ")[0]);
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
  settings.extraKnownMarketplaces = { ...(settings.extraKnownMarketplaces ?? {}), ...snippet.extraKnownMarketplaces };
  settings.enabledPlugins = { ...(settings.enabledPlugins ?? {}), ...snippet.enabledPlugins };
  const allow = (settings.permissions?.allow ?? []).filter((r) => !r.startsWith("Bash(node .claude/hooks/") && r !== "Bash(node --test .claude/hooks *)");
  settings.permissions = { ...(settings.permissions ?? {}), allow: [...allow, ...snippet.permissions.allow.filter((r) => !allow.includes(r))] };
  // env (CLAUDE_AUTOCOMPACT_PCT_OVERRIDE) and the other permissions stay.
  write(rel, JSON.stringify(settings, null, 2) + "\n");
  log(`edited ${rel}: hooks removed, plugin pinned, ${settings.permissions.allow.length} allow rules`);
}

// 3. The six stryker.config.mjs load the engine's options through GATED_ENGINE.
const STRYKER = ["server", "socket", "frontend", "mobile", "landing", "packages/contracts"];
for (const pkg of STRYKER) {
  const rel = `${pkg}/stryker.config.mjs`;
  edit(rel, [
    [
      /^import \{ ([\w, ]+) \} from '(?:\.\.\/)+\.claude\/hooks\/stryker-gate-options\.mjs';$/m,
      (_, names) =>
        [
          "// The engine's Stryker options come from the gated-pipeline plugin: GATED_ENGINE is",
          "// set by `gated gate-mutate` (and retire, test-dedupe) on every Stryker it starts.",
          "// By hand: GATED_ENGINE=\"$(gated path)\" npx stryker run",
          "import { pathToFileURL as gatedEngineUrl } from 'node:url';",
          "if (!process.env.GATED_ENGINE) throw new Error('GATED_ENGINE is not set: run Stryker through `gated gate-mutate`');",
          `const { ${names} } = await import(gatedEngineUrl(\`\${process.env.GATED_ENGINE}/stryker-gate-options.mjs\`).href);`,
        ].join("\n"),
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
