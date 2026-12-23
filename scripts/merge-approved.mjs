#!/usr/bin/env node
// Merge an item branch the USER approved (feature pipeline-pl-1-33, PL-27/28).
//
// The approval is written by answer-gate.mjs when the user answers the merge
// question (`wf.mjs merge-question`) with its approve label — a PostToolUse
// hook of AskUserQuestion, fed by Claude Code and not by the model, and
// guard-stage denies every tool write into .claude/state/approvals/ — of the
// MAIN checkout, shared by every worktree (state.mjs › mainRoot). An approval
// typed the old way (`/approve`, no `via` field) still merges. This script
// refuses when:
//   - HEAD is not the item's base (itemBase: `development`, or the base a /hotfix
//     recorded from the user's answer — `main` only for a hotfix whose state says so);
//   - there is no approval for the branch;
//   - the branch moved after it was approved (the user reviewed another HEAD);
//   - the summary page decided DO NOT MERGE and the approval carries no override
//     (the answer `Merge anyway` is one);
//   - the page decision is unavailable (neither computed now nor recorded with
//     the approval) and there is no override — fail closed;
//   - the merge brought nothing in ("Already up to date");
//   - the merge result (`git merge-tree --write-tree`, computed before the
//     merge commit and without touching the checkout) holds a `docs/` that
//     fails `okf-check --structure` and the approval carries no override (fix
//     okf-structure-development). With the override the check does not block;
//     every merge reports it in the `okf` field;
//   - development moved while that check ran, or during the merge (HEAD is
//     not the merge commit this run made: nothing is reset), or the merge
//     commit does not hold the tree the check read (then it is undone): the
//     check and the merge use the same pinned commits — development as it was
//     and the approved sha, which is what gets merged, never the branch ref.
// Before the merge commit the typecheck/build checks run (merge-approved-checks-first): on a
// temporary detached worktree holding the exact merge commit (the tree the OKF check read, the
// two pinned parents), for each merged package and each consumer of a merged package of packages/
// (preMergePlan: `ci --ignore-scripts`, `prepareMerge`, `postMerge`), never in the main checkout.
// A red check, or one that did not run, refuses (exit 1, development as it was) unless the approval
// carries a `checksOverride` naming this development and exactly these red lines (the report then says
// `preMerge: fail (override) — …`). development read again after the last check must still be the
// pinned one, else the run refuses. The tree is removed on every way out, SIGINT/SIGTERM included: a
// signal that comes before the point of no return (the last check returned, the tree removed) ends
// the checks and refuses — development never moves after it; one that comes later changes nothing and
// the run ends as it decides, a merge reported as a merge (see runStop).
// It merges LOCALLY (`git merge --no-ff`) and never pushes — pushing stays the
// user's own step. Then only the item's e2e specs run (the pre-merge plan never
// runs twice) — every check by argv, never through a shell (fix hooks-package-contracts).
//
//   node .claude/hooks/merge-approved.mjs <branch>   (run from the main checkout, on development)
//
// Exit: 0 merged, every check passed; 1 refused; 3 merged, a check failed; 4
// merged, no check failed but the heavy queue ended the e2e check (75/76) —
// it is reported `notRun` with its `rerun`, the same command for both exits:
// run it as is from the main checkout, no `wait-mem` before it (the queue
// admission waits for memory) (fix e2e-stack-heavy-queue).

import { cli as gcli, cliShort as gcliShort } from "./plugin-root.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { approvalsDir, findRoot, mainRoot, ALLOWING, itemBase, itemBaseProblem, configBase, allBasesOf, isPageUrl, publishedLink, PAGE_KINDS } from "./state.mjs";
import { loadConfig } from "./config.mjs";
import { engineProject, VENDORED, scriptPath, engineCommand, engineScript, okfEnabled, okfMigrateScript, okfMigrateCli } from "./plugin-root.mjs";
import { commandProgram, hookRegistry, packagesTouched } from "./packages.mjs";
import { exitAfterFlush } from "./exit-after-flush.mjs";
import { runAsMain } from "./run-as-main.mjs";
import { checkBundle, isGeneratedIndex, timestampInstant } from "./okf-check.mjs";
import { HEAVY_E2E_TIMEOUT_MS, HEAVY_MEM_KILLED_EXIT, HEAVY_PREEMPTED_EXIT } from "./heavy-slot.mjs";
import { L, reEsc } from "./locale.mjs";

// `root` may be any checkout of the repo: the file is always the main one's.
export const approvalPath = (root, branch) => join(approvalsDir(root), `${branch.replace(/[^\w.-]/g, "__")}.json`);

export { ALLOWING };

// Whether an approval lets the branch merge: the user's override, or a page
// decision that allows it. No decision at all is a refusal (fail closed) —
// the page could not be computed, so nobody saw a verdict.
export function approvalAllows(approval, decision) {
  if (approval?.override) return { ok: true };
  if (!decision) return { ok: false, why: "unavailable" };
  if (!ALLOWING.has(decision)) return { ok: false, why: "refused" };
  return { ok: true };
}

export function readApproval(root, branch) {
  const file = approvalPath(root, branch);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function git(root, args) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  return { ok: r.status === 0, status: r.status, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
}

// The files the branch changed since it forked from development (`merge-base..tip`), read so that the plan
// sees every one: no rename detection — a file moved out of a package counts for the package it left as well
// as for the one it entered (merge-approved-checks-first AC-2) — and NUL-separated, so a path with a space, a
// quote or a non-ASCII byte comes as it is, never quoted. A git that fails refuses the run: an empty list would
// plan no check and merge unchecked. → { files, kept } (kept: the paths the merge holds — not deleted by the
// branch: a move's destination, never its source) or { error }.
function branchChanges(root, dev, tip) {
  const base = git(root, ["merge-base", dev, tip]);
  if (!base.ok || !base.out) return { error: `git merge-base failed (nothing was merged): ${base.err || `exit ${base.status}`}` };
  const r = spawnSync("git", ["diff", "--name-status", "--no-renames", "-z", base.out, tip], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.status !== 0) return { error: `git diff failed (nothing was merged): ${(r.stderr ?? "").trim() || `exit ${r.status}`}` };
  // `<status>\0<path>\0` per file (no rename, so never a second path).
  const parts = r.stdout.split("\0");
  const files = [];
  const kept = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    files.push(parts[i + 1]);
    if (parts[i] !== "D") kept.push(parts[i + 1]);
  }
  return { files, kept };
}

// Checks to run after the merge, from the files the merge brought in: the
// `postMerge` of each merged entry of the registry and of each consumer of a
// merged package of packages/, in registry order and once each. A merged
// package or app (any kind but a submodule) whose `node_modules` the checkout
// lacks is installed first (`ci --ignore-scripts`: its lockfile, no install script). `exists`: the disk
// probe, relative to the checkout.
export function postMergePlan(files, { registry = hookRegistry(), exists = existsSync } = {}) {
  const plan = [];
  const merged = packagesTouched(files, registry);
  const checked = new Set(merged);
  for (const e of registry) if (e.kind === "package" && merged.includes(e.id)) for (const c of e.consumers) checked.add(c);
  for (const e of registry) {
    if (!checked.has(e.id)) continue;
    if (e.kind !== "submodule" && merged.includes(e.id) && !exists(`${e.dir}/node_modules`))
      plan.push(`npm --prefix ${e.dir} ci --ignore-scripts`);
    plan.push(...e.postMerge);
  }
  const specs = files.filter((f) => /^e2e\/.*\.spec\.ts$/.test(f)).map((f) => f.slice("e2e/".length));
  if (specs.length) plan.push(`${E2E_CHECK} -- ${specs.join(" ")}`);
  return plan;
}

// The post-merge e2e check: run.mjs, which waits in the heavy queue (kind
// `e2e`) before it runs.
const E2E_CHECK = "node scripts/e2e/run.mjs";
const isE2eCheck = (cmd) => cmd === E2E_CHECK || String(cmd).startsWith(`${E2E_CHECK} `);
const CHECK_TIMEOUT_MS = 3_600_000;

// A check runs by argv: `npm` is the login shell's, `node` the running Node.
// A command that cannot run (`command refused`, `npm not found by the
// login shell`) is a failed check, and nothing ran. Every check gets an
// hour; the e2e check gets the budget of gate-mechanic's e2e step
// (HEAVY_E2E_TIMEOUT_MS: the queue wait plus the run). `spawnCheck`: the
// spawnSync the checks run through.
export function defaultRunCheck(root, spawnCheck = spawnSync) {
  return (cmd, { cwd = root } = {}) => {
    let run;
    try {
      run = commandProgram(cmd);
    } catch (e) {
      return { status: 1, tail: e.message, reason: "command refused" };
    }
    const timeout = isE2eCheck(cmd) ? HEAVY_E2E_TIMEOUT_MS : CHECK_TIMEOUT_MS;
    const r = spawnCheck(run.program, run.args, { cwd, encoding: "utf8", timeout, maxBuffer: 64 * 1024 * 1024 });
    const out = `${r.stdout ?? ""}\n${r.stderr ?? ""}${r.error ? `\n${r.error.message}` : ""}`;
    const res = { status: r.status ?? 1, tail: out.trim().split("\n").slice(-TAIL_LINES).join("\n") };
    return r.error?.code === "ETIMEDOUT" ? { ...res, reason: "timed out" } : res;
  };
}

// Why the heavy queue ended a post-merge e2e check, by its exit.
const QUEUE_ENDED = new Map([
  [HEAVY_PREEMPTED_EXIT, "preempted"],
  [HEAVY_MEM_KILLED_EXIT, "memory"],
]);

// The post-merge e2e check the heavy queue ended — preempted by a /hotfix
// incident (75) or killed for memory (76) — did not fail: it did not run. It
// is marked `notRun`, with the `reason` and the command that runs it again
// (`rerun`): the same command in both cases. Never `wait-mem` first: the
// rerun runs from the main checkout after the item's `finish`, where
// `wait-mem` has no active item (it refuses with 2, so a chain after it never
// runs) or acts on some other item's state; run.mjs's queue admission already
// waits for free memory. checksOk stays false; the exit tells it apart from a
// failed check (mergeExitCode). Any other check, and any other exit, is left
// as it is.
export function queueVerdict(check) {
  const reason = isE2eCheck(check.cmd) ? QUEUE_ENDED.get(check.status) : undefined;
  return reason ? { ...check, notRun: true, reason, rerun: check.cmd } : check;
}

// The CLI's exit: 1 refused (nothing merged); 0 merged and every check
// passed; 3 merged with a failed check; 4 merged with no failed check but
// some the queue did not let run (`notRun`: run each `rerun`).
export function mergeExitCode(res) {
  if (!res.ok) return 1;
  if (res.checksOk) return 0;
  return res.checks.some((c) => c.status !== 0 && !c.notRun) ? 3 : 4;
}

// The registry of the MERGED tree, read by a separate `node` process (the
// whole module graph of that tree, nothing cached from this process): `{
// entries }`, or `{ error }` (a string) when the file is absent, does not
// load, or loads entries of another shape than postMergePlan reads — `id` and
// `dir` non-empty strings, `consumers` and `postMerge` arrays of strings:
// such an entry would throw in postMergePlan after the merge commit, with no
// report. The error carries a fixed reason only, never an excerpt of the
// loaded file.
const nonEmpty = (v) => typeof v === "string" && v !== "";
const strings = (v) => Array.isArray(v) && v.every((s) => typeof s === "string");
const PREPARE_INVALID = "merge registry invalid";
const wellFormed = (e) => nonEmpty(e.id) && nonEmpty(e.dir) && strings(e.consumers) && strings(e.postMerge);
const REGISTRY_LOADER = `
import { pathToFileURL } from "node:url";
const m = await import(pathToFileURL(process.argv[1]).href);
const r = m.loadPackages(process.argv[2]);
const entries = r.entries.map((e) => ({ id: e.id, dir: e.dir, kind: e.kind, consumers: e.consumers, postMerge: e.postMerge, prepareMerge: e.prepareMerge }));
process.stdout.write(JSON.stringify({ entries }));
`;
export function mergedRegistry(root) {
  // A vendored engine reads the registry code of the merge result; the plugin's
  // code is its own, and the merge result only brings gated.config.json.
  const file = VENDORED ? join(root, ".claude/hooks/packages.mjs") : scriptPath("packages");
  if (!existsSync(file)) return { error: "merge registry missing: .claude/hooks/packages.mjs" };
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", REGISTRY_LOADER, file, resolve(root)], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0) return { error: `merge registry does not load (exit ${r.status ?? "null"})` };
  let parsed;
  try {
    parsed = JSON.parse(r.stdout);
  } catch {
    /* falls through */
  }
  if (!Array.isArray(parsed?.entries)) return { error: "merge registry invalid" };
  if (!parsed.entries.every(wellFormed))
    return { error: "merge registry invalid: every entry needs id and dir (non-empty text) and consumers and postMerge (lists of text)" };
  // prepareMerge: absent = [], else a list of text (merge-approved-checks-first AC-2).
  if (!parsed.entries.every((e) => e.prepareMerge === undefined || strings(e.prepareMerge))) return { error: PREPARE_INVALID };
  return { entries: parsed.entries.map((e) => ({ ...e, prepareMerge: e.prepareMerge ?? [] })) };
}

// The pre-merge plan (AC-2): the union of the plans of development's registry and of the merged
// tree's registry (development's first, no repeats), for the packages the branch touched and the
// consumers of the touched packages. Per checked entry, in registry order: `ci --ignore-scripts`
// of each package listing it in `consumers`, its own `ci`, `prepareMerge`, `postMerge`. An entry
// whose dir is absent from the merged tree goes to `skipped`. The e2e is post-merge: not here.
// `dev` / `merged`: `{ entries }` (`merged` may be `{ error }`); `exists(dir)`: dir in the merged tree.
export function preMergePlan(files, { dev, merged, exists }) {
  const plan = [];
  const skipped = [];
  const seen = new Set();
  const add = (list, line) => {
    if (seen.has(line)) return;
    seen.add(line);
    list.push(line);
  };
  for (const reg of [dev, merged]) {
    const entries = reg?.entries;
    if (!entries) continue;
    const touched = packagesTouched(files, entries);
    const checked = new Set(touched);
    for (const e of entries) if (e.kind === "package" && touched.includes(e.id)) for (const c of e.consumers ?? []) checked.add(c);
    const ci = (e) => (e.kind === "submodule" ? [] : [{ dir: e.dir, cmd: `npm --prefix ${e.dir} ci --ignore-scripts` }]);
    for (const e of entries) {
      if (!checked.has(e.id)) continue;
      const steps = [
        ...entries.filter((p) => p.kind === "package" && (p.consumers ?? []).includes(e.id)).flatMap(ci),
        ...ci(e),
        ...[...(e.prepareMerge ?? []), ...e.postMerge].map((cmd) => ({ dir: e.dir, cmd })),
      ];
      for (const { dir, cmd } of steps) {
        if (exists(dir)) add(plan, cmd);
        else add(skipped, `skipped: ${cmd} — package missing in the merge`);
      }
    }
  }
  if (merged?.error) plan.push(`did not run: merge registry — ${PREPARE_INVALID}`);
  return { plan, skipped };
}

export const MERGE_TREE_PREFIX = "gated-merge-check-";

// The tmpdir a run was given (`mergeApproved({ tmp })`) stands in for the OS one in a `prepareMergeTree` call that names none.
let injectedTmp;

// The temporary tree holding the merge result: a detached worktree of `commit` under
// `<tmp>/gated-merge-check-<pid>-<random>` (mkdtemp). `cleanup()` removes the directory and the
// git registration, and throws when the directory could not be removed.
export function prepareMergeTree(root, commit, tmp = injectedTmp ?? tmpdir()) {
  const dir = mkdtempSync(join(tmp, `${MERGE_TREE_PREFIX}${process.pid}-`));
  const add = git(root, ["worktree", "add", "--detach", "-q", dir, commit]);
  const cleanup = () => {
    git(root, ["worktree", "remove", "--force", dir]);
    rmSync(dir, { recursive: true, force: true });
    git(root, ["worktree", "prune"]);
    if (existsSync(dir)) throw new Error(`temporary tree not removed: ${dir}`);
  };
  if (!add.ok) {
    try {
      cleanup();
    } catch {
      /* the failure below stands */
    }
    throw new Error(`git worktree add failed: ${add.err || add.out}`);
  }
  return { dir, cleanup };
}

// A pid is alive when signal 0 reaches it; EPERM (another user's process) is alive too.
const pidAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code !== "ESRCH";
  }
};

// Removes the leftovers of earlier runs under `tmp`: only a real directory (never a symlink) of the
// current uid, named `gated-merge-check-<numeric pid>-<rest>`, whose pid is dead. Then `git worktree
// prune`. A removal that fails is a warning, never an error.
export function pruneMergeTrees(root, { tmp = tmpdir(), alive = pidAlive } = {}) {
  const removed = [];
  const warnings = [];
  let names = [];
  try {
    names = readdirSync(tmp);
  } catch {
    /* no tmpdir to sweep */
  }
  const name = new RegExp(`^${MERGE_TREE_PREFIX}(\\d+)-.+$`);
  for (const n of names) {
    const m = name.exec(n);
    if (!m) continue;
    const dir = join(tmp, n);
    let st;
    try {
      st = lstatSync(dir);
    } catch {
      continue;
    }
    if (!st.isDirectory() || st.isSymbolicLink()) continue;
    if (typeof process.getuid === "function" && st.uid !== process.getuid()) continue;
    if (alive(Number(m[1]))) continue;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* checked below */
    }
    if (existsSync(dir)) warnings.push(`warning: temporary tree not removed: ${dir}`);
    else removed.push(dir);
  }
  git(root, ["worktree", "prune"]);
  return { removed, warnings };
}

const TAIL_LINES = 20;
// The line a check that did not pass shows in the refusal (and the line an override names).
const checkLine = (c) => (c.reason ? `did not run: ${c.cmd} — ${c.reason}` : `red: ${c.cmd}`);
const REGISTRY_LINE = "did not run: merge registry — ";
const prefixOf = (cmd) => /^npm --prefix (\S+) /.exec(cmd)?.[1] ?? null;
const isCi = (cmd) => / ci --ignore-scripts$/.test(cmd);

// The refusal record of the pre-merge checks lives next to the approval: one file per branch.
export function checksRefusalPath(root, branch) {
  return join(approvalsDir(root), "checks-refusal", `${branch.replace(/[^\w.-]/g, "__")}.json`);
}

// Atomic write (temp file + rename): a reader never sees half a record.
function writeChecksRefusal(root, branch, sha, dev, red) {
  const file = checksRefusalPath(root, branch);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ branch, sha, dev, red }) + "\n");
  renameSync(tmp, file);
}

// The record of the last refusal of `branch` for approved sha `sha`, or null (absent, unreadable, of another sha).
export function readChecksRefusal(root, branch, sha) {
  try {
    const rec = JSON.parse(readFileSync(checksRefusalPath(root, branch), "utf8"));
    const ok = rec && rec.branch === branch && rec.sha === sha && typeof rec.dev === "string" && Array.isArray(rec.red) && rec.red.every((l) => typeof l === "string");
    return ok ? { branch: rec.branch, sha: rec.sha, dev: rec.dev, red: rec.red } : null;
  } catch {
    return null;
  }
}

// Whether the approval's `checksOverride` names this development and exactly these red lines (as a set).
export function checksOverrideMatches(approval, { dev, red }) {
  const o = approval?.checksOverride;
  if (!o || typeof o.dev !== "string" || o.dev !== dev || !Array.isArray(o.red) || !Array.isArray(red)) return false;
  const a = [...new Set(o.red)].sort();
  const b = [...new Set(red)].sort();
  return a.length === b.length && a.every((l, i) => l === b[i]);
}

// The pre-merge phase: plans from the registries, builds the temporary tree of the merge commit, runs the plan
// there (`cwd` = the tree, `phase: "pre"`), removes the tree on every way out. A plan that is empty creates no tree.
// → { checks, skipped } or { fail } (reason of a refusal).
// `stopped()`: the signal the CLI took (its name), or null — once it says one, no further check starts.
function runPreMerge({ root, files, mergeCommit, prepareTree, tmp, runCheck, avisos, stopped }) {
  const devReg = mergedRegistry(root);
  // The registry the merge leaves may differ from development's only when the branch touches what builds it:
  // gated.config.json (the plugin's registry), the vendored engine, a package.
  const registryMayChange = Boolean(devReg.error) || files.some((f) => /^(\.claude\/hooks\/|packages\/|gated\.config\.json$)/.test(f));
  if (!registryMayChange && preMergePlan(files, { dev: devReg, merged: undefined, exists: () => true }).plan.length === 0) return { checks: [], skipped: [] };
  const commit = mergeCommit();
  if (!commit.ok) return { fail: `git merge failed (nothing was merged): ${commit.err || commit.out}` };
  const notRun = (cmd, reason) => ({ cmd, status: 1, tail: "", phase: "pre", reason });
  let tree;
  try {
    tree = prepareTree(root, commit.out, tmp);
  } catch {
    return { checks: [notRun("temporary tree", "preparation failed")], skipped: [] };
  }
  const checks = [];
  let skipped = [];
  try {
    const merged = mergedRegistry(tree.dir);
    const planned = preMergePlan(files, { dev: devReg, merged, exists: (d) => existsSync(join(tree.dir, d)) });
    skipped = planned.skipped;
    if (planned.plan.length === 0) return { checks, skipped };
    const prepares = new Map();
    for (const reg of [devReg, merged]) for (const e of reg.entries ?? []) for (const c of e.prepareMerge ?? []) prepares.set(c, e.dir);
    const noInstall = new Set();
    const noPrepare = new Set();
    for (const cmd of planned.plan) {
      if (stopped()) break;
      if (cmd.startsWith(REGISTRY_LINE)) {
        checks.push(notRun("merge registry", cmd.slice(REGISTRY_LINE.length)));
        continue;
      }
      const dir = prepares.get(cmd) ?? prefixOf(cmd);
      if (dir && noInstall.has(dir)) {
        checks.push(notRun(cmd, "install failed"));
        continue;
      }
      if (dir && noPrepare.has(dir) && !prepares.has(cmd)) {
        checks.push(notRun(cmd, "preparation failed"));
        continue;
      }
      let res;
      try {
        res = runCheck(cmd, { cwd: tree.dir, phase: "pre" }) ?? { status: 0 };
      } catch (e) {
        res = { status: 1, tail: String(e?.message ?? e) };
      }
      const check = { cmd, ...res, status: typeof res.status === "number" ? res.status : 1, phase: "pre" };
      if (check.status !== 0) {
        if (isCi(cmd)) {
          check.reason ??= "install failed";
          if (dir) noInstall.add(dir);
        } else if (prepares.has(cmd)) {
          check.reason ??= "preparation failed";
          noPrepare.add(dir);
        }
      }
      checks.push(check);
    }
    return { checks, skipped };
  } finally {
    try {
      tree.cleanup();
    } catch {
      avisos.push(`warning: temporary tree not removed: ${tree.dir}`);
    }
  }
}

// A run nobody can interrupt (called in process): the checks always start and the run decides alone.
const NO_STOP = { startChecks: () => true, stopped: () => null, decide: () => true };

// decision: the verdict of the summary page ("MERGE" | "MERGE WITH CONDITIONS" |
// "DO NOT MERGE" | null when it could not be computed). `stop`: the CLI's signal state (runStop),
// NO_STOP when absent.
export function mergeApproved(opts) {
  const avisos = [];
  const res = mergeRun({ ...opts, runCheck: opts.runCheck ?? defaultRunCheck(opts.root), avisos });
  try {
    if (res.ok) rmSync(checksRefusalPath(opts.root, opts.branch), { force: true });
    else if (res.red && res.dev) writeChecksRefusal(opts.root, opts.branch, readApproval(opts.root, opts.branch)?.sha, res.dev, res.red);
  } catch {
    avisos.push("warning: record of the checks refusal not saved");
  }
  return avisos.length ? { ...res, avisos } : res;
}

function mergeRun({ root, branch, decision, runCheck, prepareTree = prepareMergeTree, tmp, alive, avisos, stop = NO_STOP }) {
  // `branch --show-current` and `refs/heads/`, never the short name alone: a
  // tag of the same name wins git's lookup (`heads/development`, a stale sha).
  const current = git(root, ["branch", "--show-current"]).out;
  const ref = `refs/heads/${branch}`;
  // The branch the item merges into: its recorded base (a /hotfix the user sent to main), else the
  // configured base. A base the item may not have refuses — never a fallback to another branch.
  const target = branchBase(root, branch);
  if (target.problem) return { ok: false, reason: `${branch}: ${target.problem} — nothing was merged` };
  const base = target.base;
  if (current !== base)
    return { ok: false, reason: `the approved merge of ${branch} goes only into ${base}: HEAD is on ${current || "?"} — check out ${base} in the main checkout` };
  const approval = readApproval(root, branch);
  const ask = `the merge question (${gcli("wf")} merge-question ${branch})`;
  if (!approval) return { ok: false, reason: `no approval for ${branch}: the user must answer ${ask}` };
  // The user approved a merge into one branch: an approval for another base merges nothing.
  if ((approval.base ?? configBase(target.cfg)) !== base)
    return { ok: false, reason: `the approval of ${branch} is for a merge into ${approval.base ?? configBase(target.cfg)}, not ${base} — the user answers ${ask} again` };
  const head = git(root, ["rev-parse", "--verify", `${ref}^{commit}`]);
  if (!head.ok) return { ok: false, reason: `unknown branch: ${branch}` };
  if (head.out !== approval.sha)
    return {
      ok: false,
      reason: `the branch moved after approval (approved ${approval.sha.slice(0, 8)}, now ${head.out.slice(0, 8)}) — the user reviews again and answers ${ask}`,
    };
  // The decision computed now wins; the one recorded with the approval stands
  // in when the item's worktree is gone.
  const verdict = decision ?? approval.decision ?? null;
  const allows = approvalAllows(approval, verdict);
  if (!allows.ok && allows.why === "unavailable")
    return {
      ok: false,
      reason: `page decision unavailable for ${branch} (neither computed now nor recorded in the approval): only with an override — ${ask} answered with "Merge anyway"`,
    };
  if (!allows.ok)
    return { ok: false, reason: `the page decided ${verdict}: only with an override — ${ask} answered with "Merge anyway"` };

  // Leftovers of earlier runs (a dead pid) go before this run makes its own tree.
  avisos.push(...pruneMergeTrees(root, { tmp, alive }).warnings);

  // From here on only the two pinned commits are used — development as it is
  // now and the approved head of the branch — never the refs again: another
  // merge into development, or a commit on the branch, while the check below
  // runs must not land a tree nobody checked (R-3).
  const dev = git(root, ["rev-parse", "--verify", `refs/heads/${base}^{commit}`]).out;
  const tip = head.out;

  // The docs/ the merge would leave in development, checked before the merge
  // commit and without touching the checkout: a structure error refuses
  // (nothing ran, so nothing to undo); the override merges anyway and says so
  // in `okf`. A conflicting result is left to `git merge`, which fails and is
  // undone below — the conflict is what the user has to solve first.
  let okf;
  try {
    okf = mergeResultOkf(root, tip, dev);
  } catch (e) {
    return { ok: false, reason: `could not check the OKF bundle in the merge result (nothing was merged): ${e.message}` };
  }
  // A conflict the resolver does not own: nothing runs (no `git merge`, so the
  // index and the working tree are never touched) — all or nothing.
  if (okf.okfUnresolved.length)
    return {
      ok: false,
      reason: `git merge failed (undone): a conflict that is not only in a regenerated or stamped file — ${okf.okfUnresolved.join(", ")}`,
      okfUnresolved: okf.okfUnresolved,
    };
  const forced = Boolean(approval.override);
  if (okf.errors.length && !forced)
    return {
      ok: false,
      reason: `OKF bundle invalid in the merge result — ${okfProblems(okf.errors)}\nwhat to do: in the worktree of ${branch}, merge ${base}, run ${okfMigrateCli()} --stamp, fix by hand whatever ${gcli("okf-check")} --structure still reports, commit and redo ${ask}`,
    };
  let okfReport;
  if (okf.skipped) okfReport = "skipped (docs/index.md missing)";
  else if (!okf.errors.length) okfReport = forced ? "clean (override)" : "clean";
  else okfReport = `fail (override) — ${okfProblems(okf.errors)}`;

  // development moved while the check ran: the tree checked is not the one
  // the merge would make. Nothing ran yet, so nothing to undo.
  const before = git(root, ["rev-parse", "HEAD"]).out;
  if (before !== dev || git(root, ["branch", "--show-current"]).out !== base)
    return { ok: false, reason: `${base} moved during the OKF bundle check — redo ${ask}` };
  const changes = branchChanges(root, dev, tip);
  if (changes.error) return { ok: false, reason: changes.error };
  const { files } = changes;
  // The approved commit, not the ref (it may have moved since the check). The
  // explicit subject keeps git's usual "Merge branch '<branch>' into …".
  const subject = `Merge branch '${branch}' into ${current}`;
  // The merge commit as the check read it: the tree `okf.tree` with the two pinned parents. It is the
  // commit the temporary tree holds and, when a conflict was resolved, the commit that moves development.
  let made = null;
  const mergeCommit = () => (made ??= git(root, ["commit-tree", okf.tree, "-p", dev, "-p", tip, "-m", subject]));

  // The pre-merge checks run on a temporary tree holding that commit, before development moves. A
  // signal to the CLI refuses the run up to the point of no return below (`decide`, after the last
  // check and the removal of the tree): it comes before every other reason, records no refusal of
  // the checks and leaves the approval as it is. Past that point the run ends as it decides.
  const interrupted = () => ({
    ok: false,
    reason: `run interrupted by ${stop.stopped() ?? "signal"} before the merge (nothing was merged) — run ${gcli("merge-approved")} ${branch} again`,
  });
  if (!stop.startChecks()) return interrupted();
  let pre;
  injectedTmp = tmp;
  try {
    pre = runPreMerge({ root, files, mergeCommit, prepareTree, tmp, runCheck, avisos, stopped: stop.stopped });
  } finally {
    injectedTmp = undefined;
  }
  if (!stop.decide()) return interrupted();
  if (pre.fail) return { ok: false, reason: pre.fail };
  const preChecks = pre.checks;
  if (preChecks.length) {
    // development read again after the last check: it must still be the one the tree was made from.
    const nowDev = git(root, ["rev-parse", `refs/heads/${base}^{commit}`]).out;
    if (nowDev !== dev || git(root, ["rev-parse", "HEAD"]).out !== dev)
      return { ok: false, reason: `${base} moved during the checks — redo ${ask}`, checks: preChecks };
  }
  const reds = preChecks.filter((c) => c.status !== 0);
  // The red lines the user's checksOverride let through (null: none).
  let overridden = null;
  if (reds.length) {
    const red = reds.map(checkLine);
    if (!checksOverrideMatches(approval, { dev, red })) {
      const body = reds.map((c) => [checkLine(c), ...String(c.tail ?? "").split("\n").filter(Boolean).slice(-TAIL_LINES)].join("\n")).join("\n");
      return { ok: false, reason: `pre-merge checks did not pass (nothing was merged):\n${body}`, red, dev, checks: preChecks };
    }
    for (const c of reds) c.override = true;
    overridden = red;
  }
  // The cached stat of the checkout's index is refreshed right before the
  // merge steps — after the pre-merge checks, which can last long: a file
  // touched during them with the same bytes (only its stat changed) would
  // read as "not uptodate" to `read-tree -m -u` (which does not refresh;
  // `git merge` refreshes itself) and refuse an approved merge. The refresh
  // writes no content: a file with a real local change stays modified (the
  // non-zero exit that reports it is no error here) and is refused below.
  git(root, ["update-index", "-q", "--refresh"]);
  // A resolved conflict cannot go through `git merge` (it would stop on the
  // conflict): the commit is written from the tree the check read, with the
  // two pinned parents, and development moves only if it is still at `dev`
  // (compare-and-swap). Then the index and the working tree follow with a
  // two-way `read-tree -m -u dev new`, which refuses a local change in a file
  // the merge touches and leaves any other one alone; on refusal the ref goes
  // back (only if it is still our commit).
  if (okf.okfResolved.length) {
    const commit = mergeCommit();
    if (!commit.ok) return { ok: false, reason: `git merge failed (nothing was merged): ${commit.err || commit.out}` };
    const moved = git(root, ["update-ref", "-m", `merge: ${subject}`, `refs/heads/${base}`, commit.out, dev]);
    if (!moved.ok) return { ok: false, reason: `${base} moved during the merge — this run undid nothing; check ${base} and redo ${ask}` };
    const follow = git(root, ["read-tree", "-m", "-u", dev, commit.out]);
    if (!follow.ok) {
      const back = git(root, ["update-ref", "-m", `merge undone: ${subject}`, `refs/heads/${base}`, dev, commit.out]);
      return {
        ok: false,
        reason: back.ok
          ? `git merge failed (undone): ${follow.err || follow.out}`
          : `git merge failed and ${base} moved during the merge (${back.err || back.out}) — check ${base} and redo ${ask}`,
      };
    }
  }
  const merge = okf.okfResolved.length ? { ok: true, out: "" } : git(root, ["merge", "--no-ff", "--no-edit", "-m", subject, tip]);
  if (!merge.ok) {
    git(root, ["merge", "--abort"]);
    return { ok: false, reason: `git merge failed (undone): ${merge.err || merge.out}` };
  }
  // "Already up to date" exits 0 and merges nothing: not a merge.
  const merged = git(root, ["rev-parse", "HEAD"]).out;
  if (merged === before)
    return { ok: false, reason: `nothing was merged: ${branch} is already contained in ${current} (${merge.out || "Already up to date"})` };
  // HEAD is the merge commit this run made only when its parents are exactly
  // [ORIG_HEAD, tip]: `git merge` sets ORIG_HEAD to the HEAD it started from,
  // also when it merges nothing. Anything else is someone else's commit —
  // development moved to a commit that already holds the approved sha
  // (Already up to date, a fast-forward) or a commit landed right after this
  // merge — and nothing is reset: only our own commit is ever undone.
  const orig = okf.okfResolved.length ? dev : git(root, ["rev-parse", "--verify", "--quiet", "ORIG_HEAD"]).out;
  const ours = orig !== "" && git(root, ["rev-list", "--parents", "-n", "1", merged]).out === `${merged} ${orig} ${tip}`;
  if (!ours) return { ok: false, reason: `${base} moved during the merge — this run undid nothing; check ${base} and redo ${ask}` };
  // The merge commit holds exactly the tree the check read (R-3), or it is
  // undone: development moved between the pin above and `git merge`. Only this
  // merge commit is taken back (to its own first parent, whatever landed
  // before it stays); `--keep` keeps the uncommitted files of the checkout.
  if (git(root, ["rev-parse", `${merged}^{tree}`]).out !== okf.tree) {
    const undo = git(root, ["rev-parse", "HEAD"]).out === merged ? git(root, ["reset", "-q", "--keep", orig]) : { ok: false, err: `${base} moved after the merge` };
    return {
      ok: false,
      reason: undo.ok
        ? `the merge commit does not hold the tree the OKF bundle check read (${base} moved during the merge) — undone; redo ${ask}`
        : `the merge commit ${merged.slice(0, 8)} does not hold the tree the OKF bundle check read and was not undone (${undo.err || undo.out}) — undo it by hand before redoing ${ask}`,
    };
  }
  // After the commit only the e2e check of postMergePlan runs: an empty registry leaves just that entry. It reads
  // the files the merge holds: a spec the branch moved runs at its new path, never at the one that is gone.
  const post = postMergePlan(changes.kept, { registry: [] }).map((cmd) =>
    queueVerdict({ cmd, ...(runCheck(cmd, { cwd: root, phase: "post" }) ?? { status: 0 }), phase: "post" }),
  );
  const checks = [...preChecks, ...post];
  const tokens = recordTokens(root, branch, merged);
  // A merge into a base other than the configured one (a /hotfix sent to main) leaves that base
  // ahead of the configured one: the back-merge is the user's next step, and so is the project's
  // own step after a merge into it (`branches.afterMergeHint`). Printed only, never run.
  const next = afterMergeSteps(target.cfg, base);
  // The published pages are temporary: merged, they go. Named here, deleted by the agent.
  const temporaryPages = mergedPages(root, branch, tip, files, approval);
  return {
    ok: true,
    merged: branch,
    into: current,
    ...(next.length ? { next } : {}),
    ...(temporaryPages.length ? { temporaryPages } : {}),
    sha: approval.sha,
    override: approval.override ?? null,
    okf: okfReport,
    okfResolved: okf.okfResolved,
    checks,
    checksOk: checks.every((c) => c.status === 0),
    // The pre-merge checks merged over, reported the way `okf` reports an OKF override (Q-2).
    ...(overridden ? { preMerge: `fail (override) — ${overridden.join(" · ")}` } : {}),
    ...(pre.skipped.length ? { skipped: pre.skipped } : {}),
    tokens,
  };
}

// merge-tokens-topup AC-1: the cost of the merge is recorded by a child process run from the files that just
// entered development (`record-tokens`), so the code of the merged branch computes it. The child's stdout is the
// only thing read; its stderr is dropped. Any failure leaves the merge as it is and the item doc, the card and the
// index as before the child; the reason is from a closed set — never a path, an error message or the child's stderr.
const TOKENS_TIMEOUT_DEFAULT_MS = 300_000;
const TOKENS_MAX_BUFFER = 1024 * 1024;
const CARD_REL = `docs/knowledge/${L("ledger.cardFile")}`;
const NOT_RAN = "token record did not run";
const TIMED_OUT = "token record timed out";
const CLOSED_REASONS = [
  /^[A-Za-z0-9._/-]+ moved after the merge$/,
  /^local change in [^\s/][^\s]*$/,
  /^write failed \(E[A-Z0-9]+\)$/,
  /^commit failed$/,
  /^cost computation failed$/,
  /^token record did not run$/,
  /^token record timed out$/,
];

function tokensTimeout() {
  const raw = process.env.MERGE_TOKENS_TIMEOUT_MS;
  return typeof raw === "string" && /^[0-9]+$/.test(raw.trim()) && Number(raw) > 0 ? Number(raw) : TOKENS_TIMEOUT_DEFAULT_MS;
}

// The child's stdout as a result, or null when it is not exactly one `{ok:true, commit}` / `{ok:false, reason}`.
function parseTokens(stdout, headNow) {
  let v;
  try {
    v = JSON.parse(String(stdout).trim());
  } catch {
    return null;
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const keys = Object.keys(v).sort().join(",");
  if (v.ok === true && keys === "commit,ok")
    return typeof v.commit === "string" && /^[0-9a-f]{40}$/.test(v.commit) && v.commit === headNow ? { ok: true, commit: v.commit } : null;
  if (v.ok === false && keys === "ok,reason")
    return typeof v.reason === "string" && CLOSED_REASONS.some((re) => re.test(v.reason)) ? { ok: false, reason: v.reason } : null;
  return null;
}

// Paths git shows as changed (tracked or untracked), one by one.
function dirtyPaths(root) {
  const r = spawnSync("git", ["status", "--porcelain", "-z", "-uall"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 });
  return new Set((r.stdout ?? "").split("\0").filter((e) => e.length > 3).map((e) => e.slice(3)));
}

// After a failed child: the item doc and the card that were clean before go back to HEAD (tree and index), and the
// temp files `.<name>.<pid>.tmp` of either (any pid) are deleted. A file already changed before is never touched.
function cleanAfterChild(root, slug, before) {
  const escaped = slug.replace(/[^a-z0-9-]/g, "");
  const docRe = new RegExp(`^docs/(?:[^/]+/)*\\d{4}-\\d{2}-\\d{2}-${escaped}\\.md$`);
  const tmpRe = new RegExp(`^docs/(?:[^/]+/)*\\.(?:\\d{4}-\\d{2}-\\d{2}-${escaped}\\.md|${reEsc(L("ledger.cardFile"))})\\.\\d+\\.tmp$`);
  for (const p of dirtyPaths(root)) {
    if (before.has(p)) continue;
    if (p === CARD_REL || docRe.test(p)) {
      git(root, ["reset", "-q", "HEAD", "--", p]);
      if (git(root, ["cat-file", "-e", `HEAD:${p}`]).ok) git(root, ["checkout", "-q", "HEAD", "--", p]);
      else rmSync(join(root, p), { force: true });
    } else if (tmpRe.test(p)) {
      rmSync(join(root, p), { force: true });
    }
  }
}

function recordTokens(root, branch, merged) {
  const slug = branch.replace(/^worktree-/, "");
  const before = dirtyPaths(root);
  const r = spawnSync(process.execPath, [engineScript(root, "merge-approved"), "record-tokens", branch, merged], {
    cwd: root,
    env: process.env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: TOKENS_MAX_BUFFER,
    killSignal: "SIGKILL",
    timeout: tokensTimeout(),
  });
  const headNow = () => git(root, ["rev-parse", "HEAD"]).out;
  if (!r.error && r.status === 0) {
    const parsed = parseTokens(r.stdout, headNow());
    if (parsed) return parsed;
  }
  try {
    const top = headNow();
    const parents = git(root, ["rev-list", "--parents", "-n", "1", top]).out.split(" ").slice(1);
    if (parents.length === 1 && parents[0] === merged && git(root, ["log", "-1", "--format=%s", top]).out === `docs(${slug}): token cost at merge`)
      return { ok: true, commit: top };
    cleanAfterChild(root, slug, before);
  } catch {
    /* the reason below stands */
  }
  return { ok: false, reason: r.error?.code === "ETIMEDOUT" ? TIMED_OUT : NOT_RAN };
}

// token-ledger AC-9 / merge-tokens-topup AC-2, AC-3: the body of `record-tokens`, run in the repository of this
// script. HEAD must be `merged` on development before the cost is computed and again right after, before anything
// is written; then the item doc and the card must have no local change. Nothing is written on a refusal.
export async function recordTokensInProcess(root, branch, merged) {
  const slug = branch.replace(/^worktree-/, "");
  // Outside the try: a ledger that does not load makes the process fail, which the parent reports as "did not run".
  const { mergeCost } = await import("./token-ledger.mjs");
  const files = [];
  const restore = () => {
    for (const f of files) {
      git(root, ["reset", "-q", "HEAD", "--", f]);
      if (git(root, ["cat-file", "-e", `HEAD:${f}`]).ok) git(root, ["checkout", "-q", "HEAD", "--", f]);
      else rmSync(join(root, f), { force: true });
    }
  };
  // The branch the merge went into: the configured base, or another base the config offers a /hotfix.
  let bases = ["development"];
  try {
    bases = allBasesOf(loadConfig(root));
  } catch {
    /* no readable config: the default base */
  }
  const into = git(root, ["branch", "--show-current"]).out;
  const base = bases.includes(into) ? into : bases[0];
  const moved = () => git(root, ["rev-parse", "HEAD"]).out !== merged || git(root, ["branch", "--show-current"]).out !== base;
  try {
    if (moved()) return { ok: false, reason: `${base} moved after the merge` };
    let plan;
    try {
      plan = mergeCost(root, slug);
    } catch {
      plan = { error: true };
    }
    if (moved()) return { ok: false, reason: `${base} moved after the merge` };
    if (!plan || plan.error) return { ok: false, reason: "cost computation failed" };
    for (const f of [plan.docPath, plan.cardPath]) {
      const dirty = git(root, ["diff", "--name-only", "HEAD", "--", f]).out || git(root, ["ls-files", "--others", "--exclude-standard", "--", f]).out;
      if (dirty) return { ok: false, reason: `local change in ${f}` };
    }
    const put = (f, text) => {
      mkdirSync(dirname(join(root, f)), { recursive: true });
      const tmp = join(root, dirname(f), `.${f.split("/").pop()}.${process.pid}.tmp`);
      try {
        writeFileSync(tmp, text);
        renameSync(tmp, join(root, f));
      } finally {
        rmSync(tmp, { force: true });
      }
    };
    try {
      for (const [f, text] of [[plan.docPath, plan.doc], [plan.cardPath, plan.card]]) {
        files.push(f);
        put(f, text);
      }
    } catch (e) {
      restore();
      return { ok: false, reason: `write failed (${/^E[A-Z0-9]+$/.test(e?.code ?? "") ? e.code : "EIO"})` };
    }
    const added = git(root, ["add", "--", ...files]);
    const commit = added.ok ? git(root, ["commit", "-q", "-m", `docs(${slug}): token cost at merge`, "--", ...files]) : added;
    if (!commit.ok) {
      restore();
      return { ok: false, reason: "commit failed" };
    }
    return { ok: true, commit: git(root, ["rev-parse", "HEAD"]).out };
  } catch {
    try {
      restore();
    } catch {
      /* nothing more to undo */
    }
    return { ok: false, reason: "write failed (EIO)" };
  }
}

// The decision the page shows, from the item's own worktree when it still
// exists (summary-facts reads the doc and the archived state there).
// The worktree that has `branch` checked out, or null.
function branchWorktree(root, branch) {
  const list = git(root, ["worktree", "list", "--porcelain"]).out.split("\n\n");
  const wt = list.find((b) => b.split("\n").includes(`branch refs/heads/${branch}`));
  return wt?.match(/^worktree (.*)$/m)?.[1] ?? null;
}
// After `finish` the item's state is archived: the newest archive of the tree stands for it.
function newestArchive(dir) {
  const archive = join(dir, ".claude/state/archive");
  if (existsSync(join(dir, ".claude/state/current.json")) || !existsSync(archive)) return null;
  const newest = readdirSync(archive)
    .filter((f) => f.endsWith(".json") && !f.startsWith("."))
    .map((f) => ({ f, t: statSync(join(archive, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t)[0];
  return newest ? join(archive, newest.f) : null;
}
// The item state of `branch`, read from its worktree: the active one, else the newest archive.
// null when the branch has no worktree or the tree holds no readable state.
export function branchItemState(root, branch) {
  const dir = branchWorktree(root, branch);
  if (!dir) return null;
  const file = newestArchive(dir) ?? join(dir, ".claude/state/current.json");
  try {
    const s = JSON.parse(readFileSync(file, "utf8"));
    return s && typeof s === "object" && !Array.isArray(s) ? s : null;
  } catch {
    return null;
  }
}
// The branch `branch` merges into: `{ base, problem, cfg }`. The item's own base (itemBase) when its
// worktree still holds its state, else the configured base. `problem`: the state records a base
// the item may not have (another lane, or a base the config does not offer) — the merge refuses.
export function branchBase(root, branch) {
  let cfg = null;
  try {
    cfg = loadConfig(findRoot(mainRoot(root)));
  } catch {
    /* an unreadable config: the default base */
  }
  const state = branchItemState(root, branch);
  return { base: itemBase(state, cfg), problem: itemBaseProblem(state, cfg), cfg, pages: recordedPages(state?.pages) };
}
// The published pages, spec first: `[{ page, url }]`, each url once. Each kind comes from the item's
// record (`wf page`: the approval's copy, else the item state), else — an item from before the
// record — from the link under the doc's old heading. The pages are temporary: merged, they go.
const PAGE_ORDER = ["spec", "plan", "summary"];
export function recordedPages(pages) {
  if (!pages || typeof pages !== "object" || Array.isArray(pages)) return null;
  const out = {};
  for (const k of PAGE_ORDER) if (isPageUrl(pages[k])) out[k] = pages[k];
  return Object.keys(out).length ? out : null;
}
export function publishedPages(doc, recorded = null) {
  const out = [];
  const seen = new Set();
  for (const page of PAGE_ORDER) {
    const url = recorded?.[page] ?? (typeof doc === "string" ? publishedLink(doc, reEsc(L(PAGE_KINDS[page]))) : null);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push({ page, url });
  }
  return out;
}
// The item's pages at the merge (commit `tip`): the approval's record, else the item state's, each
// missing kind from the item doc as merged (the state's doc path, else the one item doc the merge changed).
function mergedPages(root, branch, tip, files, approval) {
  const state = branchItemState(root, branch);
  const recorded = { ...(recordedPages(state?.pages) ?? {}), ...(recordedPages(approval?.pages) ?? {}) };
  const named = state?.artifacts?.doc;
  const docs = files.filter((f) => /^docs\/(features|fixes|hotfixes|retires)\/[^/]+\.md$/.test(f));
  const path = typeof named === "string" ? named : docs.length === 1 ? docs[0] : null;
  const shown = path ? git(root, ["show", `${tip}:${path}`]) : null;
  return publishedPages(shown?.ok ? shown.out : null, recorded);
}
// What the user does after a merge into `base`: the back-merge into the configured base (when
// `base` is another one) and the project's hint for `base`. Text only.
export function afterMergeSteps(cfg, base) {
  const steps = [];
  const def = configBase(cfg);
  if (base !== def) steps.push(`${base} now ahead of ${def}: merge ${base} into ${def} next`);
  const hint = cfg?.branches?.afterMergeHint?.[base];
  if (typeof hint === "string" && hint.trim()) steps.push(hint.trim());
  return steps;
}

export function pageDecision(root, branch) {
  const dir = branchWorktree(root, branch);
  const script = dir && engineScript(dir, "summary-facts");
  if (!script || !existsSync(script)) return null;
  // After `finish` the item's state is archived: the facts are computed from
  // the newest archive — its doc and the state itself (the bail, the gate
  // rounds, the spec approval) — so the verdict is the one of the published
  // page instead of "no active item" (AC-15 e/f).
  const args = [script];
  const file = newestArchive(dir);
  if (file) {
    args.push("--state", file);
    try {
      const doc = JSON.parse(readFileSync(file, "utf8")).artifacts?.doc;
      if (doc) args.push("--doc", doc);
    } catch {
      /* an unreadable archive is no state: the facts say "no active item" */
    }
  }
  const r = spawnSync(process.execPath, args, { cwd: dir, encoding: "utf8" });
  try {
    const facts = JSON.parse(r.stdout);
    return facts.decision?.verdict ?? null;
  } catch {
    return null;
  }
}

// How many `<file> <rule> <detail>` lines a refusal or the `okf` field shows.
const OKF_LINES = 10;

// `<n> problem(s)`, then up to OKF_LINES lines `<file> <rule>[ <detail>]` in
// the validator's order and `(+k)` for the rest. The detail is what
// okf-check reports (a link target, a field, `line <n>`), never the text of
// a doc.
function okfProblems(errors) {
  const lines = errors.slice(0, OKF_LINES).map((e) => `${e.file} ${e.rule}${e.detail ? ` ${e.detail}` : ""}`);
  if (errors.length > OKF_LINES) lines.push(`(+${errors.length - OKF_LINES})`);
  return [`${errors.length} problem(s)`, ...lines].join("\n");
}

// The regular files under `docs/` of `tree`: repository path → blob bytes. A
// symbolic link or a submodule is no file of the bundle (walkBundle skips
// them too).
function docsFiles(root, tree) {
  const ls = spawnSync("git", ["ls-tree", "-r", "-z", "--full-tree", tree, "--", "docs"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 30 });
  if (ls.status !== 0) throw new Error(`git ls-tree failed: ${(ls.stderr ?? "").trim() || `exit ${ls.status}`}`);
  const entries = [];
  for (const rec of ls.stdout.split("\0")) {
    const m = /^(?:100644|100755) blob ([0-9a-f]+)\t(docs\/.+)$/s.exec(rec);
    if (m) entries.push({ oid: m[1], path: m[2] });
  }
  const files = new Map();
  if (!entries.length) return files;
  const cat = spawnSync("git", ["cat-file", "--batch"], { cwd: root, input: entries.map((e) => `${e.oid}\n`).join(""), maxBuffer: 1 << 30 });
  if (cat.status !== 0) throw new Error(`git cat-file failed: exit ${cat.status}`);
  const out = cat.stdout;
  let pos = 0;
  for (const e of entries) {
    const nl = out.indexOf(0x0a, pos);
    const header = nl < 0 ? [] : out.subarray(pos, nl).toString("utf8").split(" ");
    if (header[1] !== "blob") throw new Error(`git cat-file failed: ${e.path}`);
    const size = Number(header[2]);
    files.set(e.path, out.subarray(nl + 1, nl + 1 + size));
    pos = nl + 1 + size + 1;
  }
  return files;
}

const OID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

// A commit argument for git: an object id or a full `refs/…` ref as given,
// else a branch name, as `refs/heads/<name>` (never the short name: a tag of
// the same name wins git's lookup).
const commitArg = (rev) => (OID.test(rev) || rev.startsWith("refs/") ? rev : `refs/heads/${rev}`);

const BLOCK_START = "<!-- okf:index:start -->";
const BLOCK_END = "<!-- okf:index:end -->";

// The text of a conflicted doc with each conflict hunk resolved, or null when
// one hunk is not resolvable (or there is none). A hunk resolves when it is
// exactly one `timestamp:` line per side inside the frontmatter, both ISO
// instants (the later wins, a tie goes to the development side — `ours`), or,
// with `allowBlock`, when it lies inside the `okf:index` block (the block is
// regenerated afterwards, so `ours` stands in). The diff3 base section is
// ignored. → { text, usedBlock }
function resolveConflictText(text, allowBlock) {
  if (text.includes("\r")) return null;
  const lines = text.split("\n");
  const out = [];
  let frontmatter = lines[0] === "---";
  let inBlock = false;
  let usedBlock = false;
  let hunks = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.startsWith("<<<<<<< ")) {
      if (frontmatter && i > 0 && line === "---") frontmatter = false;
      if (line === BLOCK_START) inBlock = true;
      else if (line === BLOCK_END) inBlock = false;
      out.push(line);
      continue;
    }
    const ours = [];
    const theirs = [];
    let side = ours;
    let closed = false;
    let j = i + 1;
    for (; j < lines.length; j++) {
      const l = lines[j];
      if (l.startsWith("|||||||")) side = [];
      else if (l === "=======") side = theirs;
      else if (l.startsWith(">>>>>>> ")) {
        closed = true;
        break;
      } else side.push(l);
    }
    if (!closed) return null;
    hunks++;
    const o = ours.length === 1 ? /^timestamp: (.*)$/.exec(ours[0]) : null;
    const t = theirs.length === 1 ? /^timestamp: (.*)$/.exec(theirs[0]) : null;
    if (frontmatter && o && t) {
      const a = timestampInstant(o[1]);
      const b = timestampInstant(t[1]);
      if (a === null || b === null) return null;
      out.push(b > a ? theirs[0] : ours[0]);
    } else if (allowBlock && inBlock && ![...ours, ...theirs].some((l) => l === BLOCK_START || l === BLOCK_END)) {
      out.push(...ours);
      usedBlock = true;
    } else return null;
    i = j;
  }
  return hunks ? { text: out.join("\n"), usedBlock } : null;
}

// The text of `path` at commit `rev`, or null when it is not a file there.
function textAt(root, rev, path) {
  const r = spawnSync("git", ["cat-file", "blob", `${rev}:${path}`], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 });
  return r.status === 0 ? r.stdout : null;
}

// The tree `tree` with `resolved` (path → bytes) swapped in, written to the
// object database through a private index: the checkout is never touched.
function treeWith(root, tree, resolved) {
  const dir = mkdtempSync(join(tmpdir(), "okf-merge-idx-"));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(dir, "index") };
    const run = (args, input) => {
      const r = spawnSync("git", args, { cwd: root, env, input, encoding: "utf8", maxBuffer: 1 << 28 });
      if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${(r.stderr ?? "").trim() || `exit ${r.status}`}`);
      return r.stdout.trim();
    };
    run(["read-tree", tree]);
    let info = "";
    for (const [path, bytes] of resolved) {
      const oid = spawnSync("git", ["hash-object", "-w", "--stdin"], { cwd: root, input: bytes, encoding: "utf8" });
      if (oid.status !== 0) throw new Error(`git hash-object failed: exit ${oid.status}`);
      info += `100644 ${oid.stdout.trim()}\t${path}\n`;
    }
    if (info) run(["update-index", "--index-info"], info);
    return run(["write-tree"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const dumpDocs = (dir, files) => {
  for (const [path, bytes] of files) {
    const abs = resolve(dir, path);
    if (!abs.startsWith(dir + sep)) continue;
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, bytes);
  }
};

// The OKF structure of the tree `development` would have with `ref`: the tree
// `git merge-tree --write-tree <base> <ref>` writes — object database only,
// never the HEAD, index or working tree of the checkout — with its `docs/`
// copied into a temporary folder (removed before returning) and read by
// okf-check in structure mode. `ref` and `base` (default: development) are
// each a commit id, a full `refs/…` ref or a branch name; mergeApproved passes
// the commit ids it pinned, so the tree checked is the tree it then commits.
//
// A conflict is resolved here when every conflicted file is a doc of docs/
// that okf-migrate regenerates (log.md, a generated index, the `okf:index`
// block of a curated one — regenerated by scripts/okf-migrate.mjs of `root`
// without --stamp: no clock) or whose conflict is only a frontmatter
// `timestamp:` line (later instant wins, a tie goes to `base`). All or
// nothing: one other conflicted file leaves the tree as git wrote it.
// → { skipped, conflict, tree, errors: [{ file, rule, detail }], okfResolved,
// okfUnresolved }: skipped when the result has no docs/index.md; conflict when
// a conflict is left (okfUnresolved not empty; the tree then carries the
// conflict markers); tree: the id of the result, already resolved when
// okfUnresolved is empty; okfResolved / okfUnresolved: repository paths,
// sorted. Throws when git cannot compute the result.
export function mergeResultOkf(root, ref, base = "development") {
  const baseArg = commitArg(base);
  const refArg = commitArg(ref);
  const mt = spawnSync("git", ["merge-tree", "--write-tree", "--no-messages", "--name-only", "-z", baseArg, refArg], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 });
  const parts = (mt.stdout ?? "").split("\0");
  const tree = parts[0];
  if ((mt.status !== 0 && mt.status !== 1) || !OID.test(tree))
    throw new Error(`git merge-tree failed: ${(mt.stderr ?? "").trim() || (mt.stdout ?? "").trim() || `exit ${mt.status}`}`);
  const conflicted = [...new Set(parts.slice(1).filter(Boolean))].sort();
  const files = docsFiles(root, tree);
  const skipped = !okfEnabled(root) || !files.has("docs/index.md");
  const left = (okfResolved, okfUnresolved) => ({ skipped, conflict: true, tree, errors: [], okfResolved, okfUnresolved });

  const resolved = new Map(); // path → resolved bytes
  const regenerate = new Set(); // paths okf-migrate rewrites
  const unresolved = [];
  for (const path of conflicted) {
    const devText = path.startsWith("docs/") && path.endsWith(".md") ? textAt(root, baseArg, path) : null;
    const tipText = devText === null ? null : textAt(root, refArg, path);
    if (tipText === null) {
      unresolved.push(path);
    } else if (path === "docs/log.md" || (path.endsWith("/index.md") && isGeneratedIndex(devText) && isGeneratedIndex(tipText))) {
      resolved.set(path, Buffer.from(devText));
      regenerate.add(path);
    } else {
      const r = resolveConflictText(files.get(path)?.toString("utf8") ?? "", path.endsWith("/index.md"));
      if (!r) unresolved.push(path);
      else {
        resolved.set(path, Buffer.from(r.text));
        if (r.usedBlock) regenerate.add(path);
      }
    }
  }
  // A conflict git reports without naming a file is not one to resolve.
  if (mt.status === 1 && !conflicted.length) unresolved.push("?");
  if (unresolved.length) return left([...resolved.keys()].sort(), unresolved.sort());

  const final = new Map(files);
  for (const [path, bytes] of resolved) final.set(path, bytes);
  const dirs = [];
  try {
    if (regenerate.size) {
      const dir = mkdtempSync(join(tmpdir(), "okf-merge-"));
      dirs.push(dir);
      dumpDocs(dir, final);
      const mig = spawnSync(process.execPath, [okfMigrateScript(root), "--root", join(dir, "docs")], { cwd: dir, encoding: "utf8" });
      let invalid = [];
      try {
        invalid = JSON.parse(mig.stdout).invalid ?? [];
      } catch {
        invalid = ["?"];
      }
      const rewritten = [...regenerate].every((p) => existsSync(join(dir, p)));
      if (mig.status !== 0 || invalid.length || !rewritten) {
        const kept = [...resolved.keys()].filter((p) => !regenerate.has(p));
        return left(kept.sort(), [...regenerate].sort());
      }
      for (const path of regenerate) {
        const bytes = readFileSync(join(dir, path));
        final.set(path, bytes);
        resolved.set(path, bytes);
      }
    }
    const resultTree = resolved.size ? treeWith(root, tree, resolved) : tree;
    const okfResolved = [...resolved.keys()].sort();
    if (skipped && !final.has("docs/index.md")) return { skipped: true, conflict: false, tree: resultTree, errors: [], okfResolved, okfUnresolved: [] };
    const dir = mkdtempSync(join(tmpdir(), "okf-merge-"));
    dirs.push(dir);
    dumpDocs(dir, final);
    return { skipped: false, conflict: false, tree: resultTree, errors: checkBundle(join(dir, "docs"), { mode: "structure" }).errors, okfResolved, okfUnresolved: [] };
  } finally {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  }
}

// The merge itself runs in a worker thread of the CLI: its checks block that thread (spawnSync), while the main
// thread stays free to take SIGINT/SIGTERM. The handlers stay on for the whole run and the CLI always waits for the
// worker's own report: the worker is the only one that moves development, so only it can say whether it did.
//
// Which of the two decides is one shared word, moved only by compare-and-swap (runStop):
//   READY ──startChecks──▶ CHECKING ──decide──▶ DECIDED   (the worker; past DECIDED a signal changes nothing)
//     └──────signal──────────┴──signal──▶ INTERRUPTED      (the main thread; startChecks/decide then fail)
// `decide` is the point of no return: it comes after the last check returned and the tree was removed, before
// development is read again. A signal that wins the swap ends the checks that run, starts no new one and makes
// the worker refuse — nothing merged, the tree gone, exit 1. One that comes after it lets the run end as it
// decides: a merge that lands is reported as one.
const SIGNALS = ["SIGINT", "SIGTERM"];
const READY = 0;
const CHECKING = 1;
const INTERRUPTED = 2;
const DECIDED = 3;

// word: Int32Array(2) on a SharedArrayBuffer — [0] the state, [1] the index in SIGNALS of the signal taken.
function runStop(word) {
  const move = (from, to) => Atomics.compareExchange(word, 0, from, to) === from;
  return {
    startChecks: () => move(READY, CHECKING),
    decide: () => move(CHECKING, DECIDED),
    stopped: () => (Atomics.load(word, 0) === INTERRUPTED ? SIGNALS[Atomics.load(word, 1)] : null),
    // → the state the signal found: READY or CHECKING when it won, INTERRUPTED or DECIDED when it changed nothing.
    interrupt(signal) {
      for (;;) {
        const now = Atomics.load(word, 0);
        if (now === INTERRUPTED || now === DECIDED) return now;
        Atomics.store(word, 1, Math.max(0, SIGNALS.indexOf(signal)));
        if (move(now, INTERRUPTED)) return now;
      }
    },
  };
}

// The check processes below `pid`, from `ps -o pid=,ppid=,comm=` text: the whole subtree (npm → shell → node), but
// never a git process nor anything below one — the worker's own git (the temporary tree being added or removed)
// finishes by itself: a git killed half-way leaves a locked worktree registration that prune does not clear.
export function checkProcesses(ps, pid) {
  const kids = new Map();
  for (const line of String(ps).split("\n")) {
    const [p, pp, ...comm] = line.trim().split(/\s+/);
    const [child, parent] = [Number(p), Number(pp)];
    if (!Number.isInteger(child) || !Number.isInteger(parent)) continue;
    kids.set(parent, [...(kids.get(parent) ?? []), { pid: child, git: comm.join(" ") === "git" }]);
  }
  const found = [];
  for (const queue = [pid]; queue.length; ) for (const k of kids.get(queue.shift()) ?? []) if (!k.git) (found.push(k.pid), queue.push(k.pid));
  return found;
}

function endChecks() {
  const ps = spawnSync("ps", ["-A", "-o", "pid=,ppid=,comm="], { encoding: "utf8" });
  for (const pid of checkProcesses(ps.stdout ?? "", process.pid)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
}

// The temporary tree is the worker's alone: runPreMerge removes it on its way out (`finally`), and no git process is
// ever ended, so that removal always runs to its end — the main thread has no tree of its own to clean.
function mergeInWorker(root, branch, decision) {
  return new Promise((done) => {
    const word = new Int32Array(new SharedArrayBuffer(8));
    const stop = runStop(word);
    const worker = new Worker(fileURLToPath(import.meta.url), { workerData: { job: "merge", root, branch, decision, word } });
    // Only a signal taken while the checks run has processes to end; the worker refuses on its own.
    const onSignal = (signal) => {
      if (stop.interrupt(signal) === CHECKING) endChecks();
    };
    for (const s of SIGNALS) process.on(s, onSignal);
    worker.on("message", (m) => m.result && done(m.result));
    worker.on("error", (e) => done({ ok: false, reason: `error while merging: ${e?.message ?? e}` }));
  });
}

if (!isMainThread && workerData?.job === "merge") {
  const { root, branch, decision, word } = workerData;
  parentPort.postMessage({ result: mergeApproved({ root, branch, decision, stop: runStop(word) }) });
}

// Whether this file is the program node runs, not a module another one imported (`runAsMain`): the real path of both
// sides. Node loads the main module from its real path (`import.meta.url`) while `argv[1]` keeps the spelling it was
// given, so through a symlinked checkout the two differ and the CLI — `record-tokens` above all — would do nothing
// and exit 0 (merge-tokens-topup AC-1, AC-4). An `argv[1]` that is no file is not this one.
const mainArgv1 = process.argv[1];
const mainUrl = import.meta.url;
if (isMainThread && runAsMain(mainArgv1, mainUrl)) {
  if (process.argv[2] === "record-tokens") {
    // Internal: acts on the repository of this script, never on the current directory.
    const [, , , branch, sha] = process.argv;
    const root = engineProject();
    const parents = typeof sha === "string" && /^[0-9a-f]{40}$/.test(sha) ? git(root, ["rev-list", "--parents", "-n", "1", sha]).out.split(" ") : [];
    const valid =
      process.argv.length === 5 && typeof branch === "string" && /^worktree-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(branch) && parents.length === 3 && parents[0] === sha;
    if (!valid) {
      process.stderr.write("usage: merge-approved.mjs record-tokens <branch> <sha of a merge commit>\n");
      exitAfterFlush(2);
    } else {
      const res = await recordTokensInProcess(root, branch, sha);
      process.stdout.write(JSON.stringify(res) + "\n");
      exitAfterFlush(0);
    }
  } else {
    const branch = process.argv[2];
    if (!branch) {
      process.stderr.write("usage: merge-approved.mjs <branch>\n");
      exitAfterFlush(1);
    } else {
      const root = findRoot(process.cwd());
      const res = await mergeInWorker(root, branch, pageDecision(root, branch));
      for (const a of res.avisos ?? []) process.stderr.write(`${a}\n`);
      process.stdout.write(JSON.stringify(res, null, 2) + "\n");
      exitAfterFlush(mergeExitCode(res));
    }
  }
}
