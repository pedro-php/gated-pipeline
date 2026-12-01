// The vendored layout the pipeline's tests were written for, assembled in a
// temporary directory (a "mirror"). The tests came from a repository where the
// engine sat in <repo>/.claude/hooks next to them, and they still address the
// engine, its test kits, the agents, the protocol and the templates by those
// paths. Two users:
//
//   scripts/run-tests.mjs  this plugin's own suite. The mirror is a fixture
//                          repository: test/fixtures settings, a git repo of
//                          its own (buildMirror()).
//   scripts/hook-tests.mjs a project's own pipeline tests (`gated hook-tests`),
//                          the ones that check the project's content against
//                          the pipeline. The mirror's root is a checkout of
//                          the project (a detached git worktree of its HEAD,
//                          with its uncommitted changes and its ignored
//                          node_modules/builds linked in), with the engine laid
//                          out under .claude as it was when vendored and
//                          committed there (buildMirror({ project })).
//
//   <mirror>/.claude/hooks/        scripts/*.mjs + test/*.mjs + test/fixtures/
//                                  (+ the project's .claude/hooks/*, which win)
//   <mirror>/.claude/agents/       agents/ (+ the project's agents)
//   <mirror>/.claude/skills/       skills/ + protocol/ as _pipeline/ (+ the project's skills)
//   <mirror>/docs/templates/       templates/ (the project's own, when it has them)
//   <mirror>/spec-rows/            test/spec-rows/ (the project's, in project mode)
//   <mirror>/scripts/okf-migrate.mjs  scripts/okf-migrate.mjs (a project script there)
//
// The engine copy runs vendored (plugin-root.mjs › VENDORED): byte-identical
// behaviour to the old layout. The md the plugin ships is rendered back to the
// vendored names (renderVendored), so wording pins hold the shipped text to
// the same text, renamed.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { PLUGIN_ROOT } from "./plugin-root.mjs";
import { PUBLIC_TOOLS } from "./guard-engine.mjs";

const at = (...p) => join(PLUGIN_ROOT, ...p);
const copy = (from, to) => cpSync(from, to, { recursive: true });

// Scripts of this directory that are not engine modules of the vendored
// layout: the two runners, and okf-migrate (a project script there).
const NOT_ENGINE = new Set(["run-tests.mjs", "hook-tests.mjs", "suite-mirror.mjs", "okf-migrate.mjs"]);

// test/not-run.txt: tests this plugin's suite does not run, because they check
// the content of the repository the engine came from (or failed there). A line
// is a test file, or `<file> :: <test name>`.
export function notRun() {
  const file = at("test", "not-run.txt");
  const lines = existsSync(file)
    ? readFileSync(file, "utf8").split("\n").map((l) => l.replace(/^#.*/, "").trim()).filter(Boolean)
    : [];
  const files = new Set(lines.filter((l) => !l.includes(" :: ")));
  const tests = new Map();
  for (const l of lines.filter((x) => x.includes(" :: "))) {
    const [f, ...name] = l.split(" :: ");
    (tests.get(f) ?? tests.set(f, []).get(f)).push(name.join(" :: "));
  }
  return { files, tests };
}

export const escapePattern = (t) => t.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

// `gated <tool>` → the vendored reference (`queue`: per tool, the forms of its
// references in order; null → names and agents only, for files already done).
export function renderVendored(text, queue) {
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

const isDir = (p) => {
  try {
    return lstatSync(p).isDirectory();
  } catch {
    return false;
  }
};

const GIT_ID = ["-c", "user.email=suite@gated", "-c", "user.name=suite", "-c", "commit.gpgSign=false", "-c", "core.hooksPath=/dev/null"];
const gitIn = (cwd, ...a) => spawnSync("git", a, { cwd, encoding: "utf8", maxBuffer: 1 << 28 });
const zlist = (r) => r.stdout.split("\0").filter(Boolean);

// The project as git sees it, in `mirror`: a detached worktree of its HEAD, its
// uncommitted changes (tracked and untracked) copied, its ignored entries
// (node_modules, builds, .env) linked — an ignored directory as a real
// directory of links, so a `dir/` pattern still matches it — and the files of
// its submodules linked into their (unpopulated) paths. Real paths, not links:
// git refuses paths "beyond a symbolic link", and tools that resolve realpaths
// (jest, tsc, npm) must stay inside the mirror.
function checkoutProject(project, mirror) {
  const add = gitIn(project, "worktree", "add", "-q", "--detach", mirror, "HEAD");
  if (add.status !== 0) throw new Error(`hook-tests: git worktree add failed in ${project}: ${add.stderr.trim()}`);
  for (const entry of zlist(gitIn(project, "status", "--porcelain", "-z", "--no-renames", "--untracked-files=all", "--ignore-submodules=all"))) {
    const rel = entry.slice(3);
    const from = join(project, rel);
    const to = join(mirror, rel);
    if (!existsSync(from)) rmSync(to, { force: true });
    else {
      mkdirSync(dirname(to), { recursive: true });
      cpSync(from, to, { verbatimSymlinks: true });
    }
  }
  const linkInto = (from, to) => {
    mkdirSync(to, { recursive: true });
    for (const name of readdirSync(from)) if (name !== ".git" && !existsSync(join(to, name))) symlinkSync(join(from, name), join(to, name));
  };
  // An ignored tree as real directories down to its files, which are linked:
  // a test may ask git about any path in it (`git check-ignore
  // server/reports/mutation/x.json`), and git refuses one beyond a link. A
  // node_modules is linked whole (packages resolve through it; it is big).
  const linkTree = (from, to) => {
    mkdirSync(to, { recursive: true });
    for (const d of readdirSync(from, { withFileTypes: true })) {
      if (d.name === ".git" || existsSync(join(to, d.name))) continue;
      if (d.isDirectory() && d.name !== "node_modules") linkTree(join(from, d.name), join(to, d.name));
      else symlinkSync(join(from, d.name), join(to, d.name));
    }
  };
  for (const entry of zlist(gitIn(project, "ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"))) {
    const rel = entry.replace(/\/$/, "");
    const from = join(project, rel);
    const to = join(mirror, rel);
    if (rel === ".claude/state" || rel === ".claude/worktrees") continue; // the items' state, the other worktrees
    if (existsSync(to)) continue;
    let dir = false;
    try {
      dir = statSync(from).isDirectory();
    } catch {
      continue;
    }
    if (dir) (basename(rel) === "node_modules" ? linkInto : linkTree)(from, to);
    else {
      mkdirSync(dirname(to), { recursive: true });
      symlinkSync(from, to);
    }
  }
  for (const line of gitIn(project, "ls-files", "-s").stdout.split("\n"))
    if (line.startsWith("160000 ")) {
      const rel = line.split("\t")[1];
      if (isDir(join(project, rel))) linkInto(join(project, rel), join(mirror, rel));
    }
}

// The plugin's hooks/hooks.json as the project hooks of the vendored layout
// (`$CLAUDE_PROJECT_DIR/.claude/hooks/<hook>.mjs`), less the `skip` hooks.
function vendoredHooks(skip = new Set()) {
  const pluginHooks = JSON.parse(readFileSync(at("hooks", "hooks.json"), "utf8")).hooks;
  const out = {};
  for (const [event, groups] of Object.entries(pluginHooks)) {
    const kept = groups
      .map((g) => ({ ...g, hooks: g.hooks.filter((h) => !skip.has(h.command.match(/scripts\/([\w-]+)\.mjs/)[1])).map((h) => ({ ...h, command: h.command.replace(/\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\//, "$CLAUDE_PROJECT_DIR/.claude/hooks/") })) }))
      .filter((g) => g.hooks.length);
    if (kept.length) out[event] = kept;
  }
  return out;
}

// A project's .claude/settings.json as the vendored layout had it: what the
// plugin wires (its hooks; `Bash(gated *)`, one rule per public tool) written
// back as project settings. A project that still has hooks keeps its own.
function vendoredSettings(file) {
  if (!existsSync(file)) return;
  const settings = JSON.parse(readFileSync(file, "utf8"));
  if (settings.hooks) return;
  settings.hooks = vendoredHooks();
  const allow = settings.permissions?.allow ?? [];
  const i = allow.indexOf("Bash(gated *)");
  if (i !== -1) {
    const tools = [...PUBLIC_TOOLS].filter((t) => !NOT_ENGINE.has(`${t}.mjs`) && existsSync(at("scripts", `${t}.mjs`)));
    allow.splice(i, 1, ...tools.map((t) => `Bash(node .claude/hooks/${t}.mjs *)`), "Bash(node --test .claude/hooks *)");
  }
  writeFileSync(file, JSON.stringify(settings, null, 2) + "\n");
}

// Removes a mirror (and, in project mode, its worktree registration).
export function removeMirror(mirror, project = null) {
  if (project) gitIn(project, "worktree", "remove", "--force", mirror);
  rmSync(mirror, { recursive: true, force: true });
  if (project) gitIn(project, "worktree", "prune");
}

// Builds the mirror and returns its path. `project`: the project whose own
// pipeline tests run there (project mode); none: this plugin's suite.
export function buildMirror({ project = null } = {}) {
  const mirror = mkdtempSync(join(tmpdir(), project ? "gated-hooktests-" : "gated-suite-"));
  const claude = join(mirror, ".claude");
  const hooks = join(claude, "hooks");
  if (project) checkoutProject(project, mirror);
  mkdirSync(hooks, { recursive: true });
  // In project mode a file the project has is the project's: nothing of the
  // plugin's replaces it (its hook tests and kits, its templates, its own
  // okf-migrate). Agents and skills the plugin ships are the plugin's.
  const lay = (from, to) => (project ? cpSync(from, to, { recursive: true, force: false }) : copy(from, to));
  for (const f of readdirSync(at("scripts"))) if (f.endsWith(".mjs") && !NOT_ENGINE.has(f)) lay(at("scripts", f), join(hooks, f));
  // okf-migrate was a script of the project, not of .claude/hooks: it goes to
  // <mirror>/scripts/, importing the engine from .claude/hooks as it did there
  // (unless the project still keeps its own).
  mkdirSync(join(mirror, "scripts"), { recursive: true });
  if (!existsSync(join(mirror, "scripts", "okf-migrate.mjs")))
    writeFileSync(
      join(mirror, "scripts", "okf-migrate.mjs"),
      readFileSync(at("scripts", "okf-migrate.mjs"), "utf8").replace(/from "\.\/(okf-check|run-as-main)\.mjs"/g, 'from "../.claude/hooks/$1.mjs"'),
    );
  for (const f of readdirSync(at("test"))) if (f.endsWith(".mjs")) lay(at("test", f), join(hooks, f));
  lay(at("test", "fixtures"), join(hooks, "fixtures"));
  copy(at("agents"), join(claude, "agents"));
  copy(at("skills"), join(claude, "skills"));
  copy(at("protocol"), join(claude, "skills", "_pipeline"));
  if (!existsSync(join(mirror, "docs", "templates"))) copy(at("templates"), join(mirror, "docs", "templates"));
  // The md the plugin ships names its tools `gated <tool>` and its agents
  // `gated-pipeline:<agent>`; the vendored layout named them by path
  // (`node .claude/hooks/<tool>.mjs`, or `<tool>.mjs` in short) and bare. The
  // mirror renders the md back to that form, each reference as the source
  // repository wrote it (test/fixtures/vendored-forms.json).
  const forms = JSON.parse(readFileSync(at("test", "fixtures", "vendored-forms.json"), "utf8")).files;
  const PLACE = [["agents/", ".claude/agents/"], ["protocol/", ".claude/skills/_pipeline/"], ["skills/", ".claude/skills/"], ["templates/", "docs/templates/"]];
  for (const [rel, seq] of Object.entries(forms)) {
    const [from, to] = PLACE.find(([f]) => rel.startsWith(f));
    const file = join(mirror, to + rel.slice(from.length));
    if (!existsSync(file) || lstatSync(file).isSymbolicLink()) continue;
    const queue = new Map();
    for (const entry of seq) {
      const [tool, form] = entry.split(":");
      (queue.get(tool) ?? queue.set(tool, []).get(tool)).push(form);
    }
    writeFileSync(file, renderVendored(readFileSync(file, "utf8"), queue));
  }
  // Bare agent names in the rest of the md the plugin ships (only its own
  // files: a project's are left as they are).
  const shipped = [
    [at("agents"), join(claude, "agents")],
    [at("skills"), join(claude, "skills")],
    [at("protocol"), join(claude, "skills", "_pipeline")],
    [at("templates"), join(mirror, "docs", "templates")],
  ];
  for (const [src, dir] of shipped) {
    if (lstatSync(dir).isSymbolicLink()) continue;
    for (const f of readdirSync(src, { recursive: true }))
      if (String(f).endsWith(".md") && existsSync(join(dir, String(f)))) {
        const file = join(dir, String(f));
        const text = readFileSync(file, "utf8");
        const out = renderVendored(text, null);
        if (out !== text) writeFileSync(file, out);
      }
  }

  if (project) {
    vendoredSettings(join(claude, "settings.json"));
    // Committed, as the vendored engine was: the project's git status stays
    // what it is, and the engine is part of the tree its tests read.
    gitIn(mirror, ...GIT_ID, "add", "-A");
    gitIn(mirror, ...GIT_ID, "commit", "-qm", "gated hook-tests: the vendored layout", "--no-verify");
    return mirror;
  }

  copy(at("test", "spec-rows"), join(mirror, "spec-rows"));
  // .claude/settings.json: the source repository's env and permissions, and the
  // plugin's hooks/hooks.json written back as project hooks — the wiring tests
  // check the plugin registers what the vendored settings did. The plugin-only
  // hooks (no-ops when vendored) are left out.
  const settings = JSON.parse(readFileSync(at("test", "fixtures", "source-settings.json"), "utf8"));
  delete settings.$comment;
  settings.hooks = vendoredHooks(new Set(["session-marker", "guard-engine"]));
  writeFileSync(join(claude, "settings.json"), JSON.stringify(settings, null, 2) + "\n");
  writeFileSync(join(mirror, ".gitignore"), "node_modules/\n.claude/state/\n.claude/worktrees/\n");
  const git = (...a) => spawnSync("git", a, { cwd: mirror, encoding: "utf8" });
  git("init", "-q", "-b", "development");
  git("-c", "user.email=suite@gated", "-c", "user.name=suite", "add", "-A");
  git("-c", "user.email=suite@gated", "-c", "user.name=suite", "commit", "-qm", "mirror", "--no-gpg-sign");
  return resolve(mirror);
}
