#!/usr/bin/env node
// Runs the engine's test suite.
//
// The suite came from a repository where the engine was vendored into
// .claude/hooks next to its tests, so the tests address the engine, agents,
// protocol and templates by those paths. Rather than rewrite them, this runner
// assembles that layout in a temporary directory (a "mirror") and runs them
// there, unchanged:
//
//   <mirror>/.claude/hooks/        scripts/*.mjs + test/*.mjs + test/fixtures/
//   <mirror>/.claude/agents/       agents/
//   <mirror>/.claude/skills/       skills/ + protocol/ as _pipeline/
//   <mirror>/docs/templates/       templates/
//   <mirror>/spec-rows/            test/spec-rows/
//   <mirror>/scripts/okf-migrate.mjs  scripts/okf-migrate.mjs (a project script there)
//
// The engine runs vendored there (byte-identical behaviour to the old layout);
// test/plugin/*.test.mjs run in place and pin the plugin layout.
//
//   node scripts/run-tests.mjs [name-or-path…] [-- node --test options]
//   GATED_KEEP_MIRROR=1 keeps the mirror and prints its path.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { PLUGIN_ROOT } from "./plugin-root.mjs";

const args = process.argv.slice(2);
const cut = args.indexOf("--");
const picked = cut === -1 ? args : args.slice(0, cut);
const opts = cut === -1 ? [] : args.slice(cut + 1);
const at = (...p) => join(PLUGIN_ROOT, ...p);

// Tests that check the content of the repository the engine came from (its
// docs, its apps and their installed tools, its git history) or that failed
// there already: listed in test/not-run.txt, not run. A line is a test file,
// or `<file> :: <test name>` for one test.
const NOT_RUN = existsSync(at("test", "not-run.txt"))
  ? readFileSync(at("test", "not-run.txt"), "utf8").split("\n").map((l) => l.replace(/^#.*/, "").trim()).filter(Boolean)
  : [];
const SKIP_FILES = new Set(NOT_RUN.filter((l) => !l.includes(" :: ")));
const SKIP_TESTS = NOT_RUN.filter((l) => l.includes(" :: ")).map((l) => l.split(" :: ").slice(1).join(" :: "));
const escape = (t) => t.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

const mirror = mkdtempSync(join(tmpdir(), "gated-suite-"));
const hooks = join(mirror, ".claude", "hooks");
const copy = (from, to) => cpSync(from, to, { recursive: true });
// okf-migrate was a script of the project, not of .claude/hooks: it goes to
// <mirror>/scripts/, importing the engine from .claude/hooks as it did there.
const PROJECT_SIDE = new Set(["run-tests.mjs", "okf-migrate.mjs"]);
for (const f of readdirSync(at("scripts"))) if (f.endsWith(".mjs") && !PROJECT_SIDE.has(f)) copy(at("scripts", f), join(hooks, f));
mkdirSync(join(mirror, "scripts"), { recursive: true });
writeFileSync(
  join(mirror, "scripts", "okf-migrate.mjs"),
  readFileSync(at("scripts", "okf-migrate.mjs"), "utf8").replace(/from "\.\/(okf-check|run-as-main)\.mjs"/g, 'from "../.claude/hooks/$1.mjs"'),
);
for (const f of readdirSync(at("test"))) if (f.endsWith(".mjs")) copy(at("test", f), join(hooks, f));
copy(at("test", "fixtures"), join(hooks, "fixtures"));
copy(at("agents"), join(mirror, ".claude", "agents"));
copy(at("skills"), join(mirror, ".claude", "skills"));
copy(at("protocol"), join(mirror, ".claude", "skills", "_pipeline"));
copy(at("templates"), join(mirror, "docs", "templates"));
// The md the plugin ships names its tools `gated <tool>` and its agents
// `gated-pipeline:<agent>`; the vendored layout named them by path
// (`node .claude/hooks/<tool>.mjs`, or `<tool>.mjs` in short) and bare. The
// mirror renders the md back to that form, each reference as the source
// repository wrote it (test/fixtures/vendored-forms.json), so the suite's
// wording pins check that the shipped text is the same text, renamed.
const forms = JSON.parse(readFileSync(at("test", "fixtures", "vendored-forms.json"), "utf8")).files;
const PLACE = [["agents/", ".claude/agents/"], ["protocol/", ".claude/skills/_pipeline/"], ["skills/", ".claude/skills/"], ["templates/", "docs/templates/"]];
for (const [rel, seq] of Object.entries(forms)) {
  const [from, to] = PLACE.find(([f]) => rel.startsWith(f));
  const file = join(mirror, to + rel.slice(from.length));
  if (!existsSync(file)) continue;
  const queue = new Map();
  for (const entry of seq) {
    const [tool, form] = entry.split(":");
    (queue.get(tool) ?? queue.set(tool, []).get(tool)).push(form);
  }
  writeFileSync(file, renderVendored(readFileSync(file, "utf8"), queue));
}
for (const dir of [join(mirror, ".claude", "agents"), join(mirror, ".claude", "skills"), join(mirror, "docs", "templates")])
  for (const f of readdirSync(dir, { recursive: true }))
    if (String(f).endsWith(".md")) {
      const file = join(dir, String(f));
      const text = readFileSync(file, "utf8");
      const out = renderVendored(text, null);
      if (out !== text) writeFileSync(file, out);
    }
copy(at("test", "spec-rows"), join(mirror, "spec-rows"));
// .claude/settings.json: the source repository's env and permissions, and the
// plugin's hooks/hooks.json written back as project hooks — the wiring tests
// check the plugin registers what the vendored settings did. The plugin-only
// hooks (no-ops when vendored) are left out.
const PLUGIN_ONLY = new Set(["session-marker", "guard-engine"]);
const settings = JSON.parse(readFileSync(at("test", "fixtures", "source-settings.json"), "utf8"));
delete settings.$comment;
const pluginHooks = JSON.parse(readFileSync(at("hooks", "hooks.json"), "utf8")).hooks;
settings.hooks = {};
for (const [event, groups] of Object.entries(pluginHooks)) {
  const kept = groups
    .map((g) => ({ ...g, hooks: g.hooks.filter((h) => !PLUGIN_ONLY.has(h.command.match(/scripts\/([\w-]+)\.mjs/)[1])).map((h) => ({ ...h, command: h.command.replace(/\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\//, "$CLAUDE_PROJECT_DIR/.claude/hooks/") })) }))
    .filter((g) => g.hooks.length);
  if (kept.length) settings.hooks[event] = kept;
}
writeFileSync(join(mirror, ".claude", "settings.json"), JSON.stringify(settings, null, 2) + "\n");
writeFileSync(join(mirror, ".gitignore"), "node_modules/\n.claude/state/\n.claude/worktrees/\n");
const git = (...a) => spawnSync("git", a, { cwd: mirror, encoding: "utf8" });
git("init", "-q", "-b", "development");
git("-c", "user.email=suite@gated", "-c", "user.name=suite", "add", "-A");
git("-c", "user.email=suite@gated", "-c", "user.name=suite", "commit", "-qm", "mirror", "--no-gpg-sign");

// `gated <tool>` → the vendored reference (`queue`: per tool, the forms of its
// references in order; null → names and agents only, for files already done).
function renderVendored(text, queue) {
  let out = text
    .replace(/^allowed-tools: Bash\(gated \*\)\n/m, "")
    .replace(/`agents\/validator-judge\.md` in the plugin directory \(`gated root` prints it\)/g, "`.claude/agents/validator-judge.md`")
    .replace(/\(rules in `agents\/validator-judge\.md` in the plugin directory, `gated root`\)/g, "(rules in `.claude/agents/validator-judge.md`)")
    .replace(/gated-pipeline:(?=[a-z])/g, "");
  if (queue)
    out = out.replace(/\bgated(\s+)([a-z][\w-]*)/g, (m, ws, tool) => {
      const form = queue.get(tool)?.shift();
      if (!form) return m;
      if (form === "short") return `${tool}.mjs`;
      if (form === "okf") return "node scripts/okf-migrate.mjs";
      if (form === "path") return `.claude/hooks/${tool}.mjs`;
      return `node${ws}.claude/hooks/${tool}.mjs`;
    });
  return out;
}

const env = { ...process.env };
delete env.NODE_TEST_CONTEXT;
delete env.CLAUDE_PLUGIN_ROOT;
delete env.CLAUDE_PLUGIN_DATA;
env.GATED_DEFAULT_CONFIG = at("test", "fixtures", "gated.config.json");
env.PATH = `${at("bin")}:${env.PATH ?? ""}`;

const all = readdirSync(hooks).filter((f) => f.endsWith(".test.mjs"));
const want = (f) => picked.length === 0 || picked.some((p) => basename(p) === f || basename(p) === `${f}`);
const mirrored = all.filter((f) => want(f) && (picked.length || !SKIP_FILES.has(f))).map((f) => join(".claude", "hooks", f));
const inPlace = readdirSync(at("test", "plugin")).filter((f) => f.endsWith(".test.mjs") && want(f)).map((f) => at("test", "plugin", f));

const skips = process.env.GATED_RUN_ALL ? [] : SKIP_TESTS.map((n) => `--test-skip-pattern=^${escape(n)}$`);
const run = (files, cwd) => (files.length ? spawnSync(process.execPath, ["--test", ...skips, ...opts, ...files], { cwd, env, stdio: "inherit" }).status ?? 1 : 0);
const status = run(mirrored, mirror) || 0;
const pluginStatus = run(inPlace, PLUGIN_ROOT);
if (process.env.GATED_KEEP_MIRROR) process.stderr.write(`mirror: ${resolve(mirror)}\n`);
else rmSync(mirror, { recursive: true, force: true });
process.exit(status || pluginStatus);
