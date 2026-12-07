// One way to launch a pipeline role (pipeline-essentials AC-3), read from the
// frontmatter of the agent files under `<root>/.claude/agents/` at the moment
// of the call (never cached, never taken from the model id).
//
//   launchFor(root, role) → { agent, model, effort } | null
//   effortOf(root, role)  → the effort of launchFor, or "unknown"
//
// The role is the one `wf.mjs model <role> <id>` records. A role with an agent
// file of its own reads that file; `depth`, `spec-blind` and every `refute*`
// run as `validator-depth`; `lens:<name>` (or the bare name) of a lens that
// `validator-judge.md` declares runs as `validator-judge`. Three roles are
// pinned (PINNED_ROLES): their launch does not come from the frontmatter.
// Anything else — no file, an unknown lens, an unreadable file, a role that
// cannot be a file name — is `null`. It never throws.
import { VENDORED, AGENTS_DIR } from "./plugin-root.mjs";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const MODELS = ["sonnet", "opus"];
const UNKNOWN_EFFORT = "unknown";

const LENS_PREFIX = "lens:";
// Roles run by an agent whose file carries another name.
const DEPTH_ROLES = new Set(["depth", "spec-blind"]);
// Roles whose launch is fixed: the agent file is the base one, the model and
// effort are not its frontmatter's.
export const PINNED_ROLES = {
  "implementer-deep": { agent: "implementer", model: "opus", effort: "xhigh" },
  "depth-recheck": { agent: "validator-depth", model: "opus", effort: "high" },
  "spec-blind-recheck": { agent: "validator-depth", model: "opus", effort: "high" },
};
// A role that can name a file of `.claude/agents/` (no separator, no `..`).
const FILE_ROLE = /^[\w-]+$/;

// The `key:` value of the frontmatter of `md`, or null without one.
function frontmatterValue(md, key) {
  const m = md.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!m) return null;
  let value = null;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(new RegExp(`^${key}:[ \\t]*(.*?)[ \\t]*$`));
    if (kv) value = kv[1];
  }
  return value;
}

// `{ model, effort }` of the agent file at `path`; null without a valid pair.
function launchOfFile(path) {
  const md = readFileSync(path, "utf8");
  const model = frontmatterValue(md, "model");
  const effort = frontmatterValue(md, "effort");
  return MODELS.includes(model) && EFFORTS.includes(effort) ? { model, effort } : null;
}

// The lenses `validator-judge.md` declares (`### LENS: <name>` headings).
function judgeLenses(agents) {
  const file = join(agents, "validator-judge.md");
  if (!existsSync(file)) return new Set();
  const names = [...readFileSync(file, "utf8").matchAll(/^### LENS: ([\w-]+)\s*$/gm)];
  return new Set(names.map((m) => m[1]));
}

export function launchFor(root, role) {
  try {
    if (typeof root !== "string" || !root || typeof role !== "string") return null;
    const pinned = Object.hasOwn(PINNED_ROLES, role) ? PINNED_ROLES[role] : null;
    if (pinned) return { ...pinned };
    const name = role.startsWith(LENS_PREFIX) ? role.slice(LENS_PREFIX.length) : role;
    if (!name) return null;
    const agents = VENDORED ? join(root, ".claude", "agents") : AGENTS_DIR;
    let agent = null;
    if (DEPTH_ROLES.has(name) || name.startsWith("refute")) agent = "validator-depth";
    else if (judgeLenses(agents).has(name)) agent = "validator-judge";
    else if (!role.startsWith(LENS_PREFIX) && FILE_ROLE.test(name)) agent = name;
    if (!agent) return null;
    const file = join(agents, `${agent}.md`);
    if (!existsSync(file)) return null;
    const launch = launchOfFile(file);
    return launch ? { agent, ...launch } : null;
  } catch {
    return null;
  }
}

export function effortOf(root, role) {
  return launchFor(root, role)?.effort ?? UNKNOWN_EFFORT;
}
