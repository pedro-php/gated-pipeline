// The environment a worktree needs before a step that spends a gate round (fix
// gateway-go-worktree-precondition): the submodules filled and every module
// dir's `node_modules` present.
//
//   checkEnv(root, { main, scope })  → { ok, missing }
//   prepareEnv(root, { main, run, replaceStale, fetchTimeoutMs, renameFn, writePorts })  → { done, warnings, missing }
//     (in a worktree, after the modules, `writePorts` — default `writeWorktreePorts` — fills the
//     `.env` port block: `.env` joins `done` when written, its warning joins `warnings`, a throw is a warning)
//
// `root` is the item's tree, `main` the checkout that owns the `.git` (default
// `mainRoot(root)`). Nothing here writes to `main`; every path reported is
// relative to the tree. The module names no app, package or submodule: they
// come from the registry and from `.gitmodules`.
//
//   node .claude/hooks/worktree-env.mjs [--prepare [--replace-stale]]   JSON on stdout, exit 0 when nothing is missing

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync,
  realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { loadPackages } from "./packages.mjs";
import { findRoot, mainRoot } from "./state.mjs";
import { writeWorktreePorts } from "./worktree-ports.mjs";

const E2E_DIR = "e2e";
const TOOLS_DIR = ".claude/tools";
const MODULES = "node_modules";
const GITLINK = "160000";
const SYMLINK = "120000";
const MARKER = ".worktree-gitlink";

// ------------------------------------------------------------------ helpers

const lstat = (p) => {
  try {
    return lstatSync(p);
  } catch {
    return null;
  }
};
const isRealDir = (p) => lstat(p)?.isDirectory() === true;
const isLink = (p) => lstat(p)?.isSymbolicLink() === true;
const entriesOf = (dir) => {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
};
// Full = a directory with at least one entry besides `.git`.
const isFull = (dir) => isRealDir(dir) && entriesOf(dir).some((n) => n !== ".git");
// A path below its base: relative, and no `.`/`..` component (`./` names the base itself).
const safeRel = (p) => p !== "" && !isAbsolute(p) && p.split(/[\\/]/).every((s) => s !== "." && s !== "..");
const realpath = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
};

function gitEnv() {
  const env = { ...process.env };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete env[k];
  return env;
}
function git(cwd, args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv(), maxBuffer: 256 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
}

const parseModulePaths = (text) => [...text.matchAll(/^\s*path\s*=\s*(.+?)\s*$/gm)].map((m) => m[1]).filter(safeRel);
function modulePaths(file) {
  try {
    return parseModulePaths(readFileSync(file, "utf8"));
  } catch {
    return [];
  }
}

// The submodules the `.gitmodules` of commit `sha` of `repo` lists: [] when the commit has no
// `.gitmodules`, null when the commit cannot be read.
function commitModulePaths(repo, sha) {
  const entry = git(repo, ["ls-tree", sha, "--", ".gitmodules"]);
  if (entry === null) return null;
  const blob = /^100(?:644|755) blob ([0-9a-f]{40})\t/.exec(entry)?.[1];
  if (!blob) return [];
  const text = git(repo, ["cat-file", "blob", blob]);
  return text === null ? null : parseModulePaths(text);
}

// The nested submodules of the full copy `path`. A materialized copy (marker, no `.git`) is its
// gitlink commit, so the list is that commit's `.gitmodules`, read in the submodule's repository of
// the principal (the copy's own file when the commit cannot be read); any other copy gets the
// tree's list and the principal's.
function nestedPaths(root, main, path) {
  const dir = join(root, path);
  const own = modulePaths(join(dir, ".gitmodules"));
  const marker = lstat(join(dir, ".git")) ? null : markerOf(dir);
  if (marker) return commitModulePaths(join(main, path), marker) ?? own;
  return [...new Set([...own, ...modulePaths(join(main, path, ".gitmodules"))])];
}

// Walks the submodules, parents first: `visit(path, parent)` returns true when the
// submodule is full, and only then are its nested ones (`nestedPaths`, prefixed) visited.
function walkSubmodules(root, main, visit) {
  const go = (rel, list) => {
    for (const name of list) {
      const path = rel ? `${rel}/${name}` : name;
      if (!visit(path, rel)) continue;
      go(path, nestedPaths(root, main, path));
    }
  };
  go("", modulePaths(join(root, ".gitmodules")));
}

// The module dirs: registry entries, the tools dir and the e2e dir with a package.json in the
// tree and a `node_modules` in the principal, in registry order, then tools, e2e last.
function moduleDirs(root, main, scope) {
  const dirs = scope === "e2e" ? [E2E_DIR] : [...loadPackages(root).entries.map((e) => e.dir), TOOLS_DIR, E2E_DIR];
  const local = new Map(loadPackages(root).entries.map((e) => [e.dir, e.worktreeLocal ?? null]));
  return [...new Set(dirs)]
    .filter((d) => existsSync(join(root, d, "package.json")) && existsSync(join(main, d, MODULES)))
    .map((dir) => ({ dir, local: local.get(dir) ?? null }));
}

// Entries of a modules dir, scoped packages expanded one level (`@x/y`).
function moduleEntries(nm, prefix = "") {
  const out = [];
  for (const name of entriesOf(nm)) {
    const rel = prefix ? `${prefix}/${name}` : name;
    if (name.startsWith("@") && isRealDir(join(nm, name))) out.push(...moduleEntries(join(nm, name), rel));
    else out.push(rel);
  }
  return out;
}

// The first component of `rel` under `nm` (from the one right below `nm` down
// to `rel` itself) that is a symlink, or null. What lies behind it is not the
// tree's own: `@prisma` linked to the principal makes `@prisma/client` the
// principal's, though `@prisma/client` itself is no link.
function firstLink(nm, rel) {
  const parts = rel.split("/");
  for (let i = 1; i <= parts.length; i++) {
    const path = join(nm, ...parts.slice(0, i));
    if (isLink(path)) return path;
  }
  return null;
}

// What a real modules dir `nm` of the tree lacks against the principal's
// `mainNm` — the one model both the guard and the prepare read:
//   shared = copy entries (`worktreeLocal.copy`) reached through a link;
//   absent = principal entries (scopes expanded, copy entries included) that
//            do not resolve in the tree.
function modulesGaps(nm, mainNm, copy) {
  return {
    shared: copy.filter((c) => firstLink(nm, c) !== null),
    absent: moduleEntries(mainNm).filter((e) => !lstat(join(nm, e))),
  };
}

// ------------------------------------------------------------------ check

export function checkEnv(root, { main = mainRoot(root), scope } = {}) {
  const missing = [];
  const same = resolve(root) === resolve(main);
  walkSubmodules(root, main, (path, parent) => {
    if (!isFull(join(root, path))) {
      missing.push(path);
      return false;
    }
    if (!same && staleSha(root, main, path, parent, new Map()) !== null) missing.push(`${path} ${STALE}`);
    return true;
  });
  for (const { dir, local } of moduleDirs(root, main, scope)) {
    const nm = join(root, dir, MODULES);
    const label = `${dir}/${MODULES}`;
    if (same) {
      if (!existsSync(nm)) missing.push(label);
      continue;
    }
    const st = lstat(nm);
    if (!st) missing.push(label);
    else if (st.isSymbolicLink()) missing.push(`${label} (shared)`);
    else {
      const { shared, absent } = modulesGaps(nm, join(main, dir, MODULES), local?.copy ?? []);
      for (const c of shared) missing.push(`${label}/${c} (shared)`);
      if (absent.length > 0) missing.push(`${label} (incomplete)`);
    }
  }
  return { ok: missing.length === 0, missing };
}

// ------------------------------------------------------------------ prepare

const tempSibling = (target) => join(dirname(target), `.${basename(target)}.tmp-${process.pid}-${randomBytes(3).toString("hex")}`);

// ---- materialization of a submodule's gitlink commit (fix escape-transfer-and-old-fork-e2e)

export const FETCH_TIMEOUT_MS = 120000;

// The environment of the fetch: a new object, the inherited `GIT_*` gone, no prompt, no `ext::`.
export function fetchEnv(baseEnv) {
  const env = {};
  for (const [k, v] of Object.entries(baseEnv)) if (!k.startsWith("GIT_")) env[k] = v;
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_ALLOW_PROTOCOL = "https:ssh:file";
  return env;
}

// `dir` is a repository of its own (git answers for `dir` itself, not for an enclosing repo).
function ownRepo(dir) {
  const top = git(dir, ["rev-parse", "--show-toplevel"])?.trim();
  return Boolean(top) && realpath(top) === realpath(dir);
}

const SHA_RE = /^[0-9a-f]{40}$/;
const validGitlink = (mode, sha) => (mode === GITLINK && SHA_RE.test(sha ?? "") && !/^0+$/.test(sha) ? sha : null);
const firstRecord = (out) => (out?.split("\n")[0] ?? "").split("\t")[0].split(" ");
// The gitlink of the first record of `git ls-files --stage`: `<mode> <sha> <stage>\t<path>`.
const stagedGitlink = (out) => {
  const [mode, sha] = firstRecord(out);
  return validGitlink(mode, sha);
};
// The gitlink of the first record of `git ls-tree`: `<mode> <type> <sha>\t<path>`.
const treeGitlink = (out) => {
  const [mode, type, sha] = firstRecord(out);
  return type === "commit" ? validGitlink(mode, sha) : null;
};
const markerOf = (dir) => {
  try {
    const text = readFileSync(join(dir, MARKER), "utf8");
    return /^[0-9a-f]{40}\n?$/.test(text) ? text.trim() : null;
  } catch {
    return null;
  }
};

// The gitlink the tree expects for submodule `path` (null = unknown): the one a materialized
// parent just recorded; for a top-level one, the tree's index; for a nested one, the parent's
// own index when the parent is a real, readable checkout, else the parent's marker commit read
// in the parent's repository of the principal; last, the parent's index in the principal. A
// real checkout's marker is never read: it is a leftover of its copy days (as `nestedPaths`).
function expectedGitlink(root, main, path, parent, known) {
  if (known.has(path)) return known.get(path);
  if (!parent) return stagedGitlink(git(root, ["ls-files", "--stage", "--", path]));
  const name = path.slice(parent.length + 1);
  const own = join(root, parent);
  if (lstat(join(own, ".git"))) {
    const fromOwn = ownRepo(own) ? stagedGitlink(git(own, ["ls-files", "--stage", "--", name])) : null;
    if (fromOwn) return fromOwn;
  } else {
    const marker = markerOf(own);
    const fromMarker = marker ? treeGitlink(git(join(main, parent), ["ls-tree", marker, "--", name])) : null;
    if (fromMarker) return fromMarker;
  }
  return stagedGitlink(git(join(main, parent), ["ls-files", "--stage", "--", name]));
}

export const STALE = "(outdated)";

// The expected gitlink when the full copy `path` is outdated, else null: no `.git` entry (a real
// checkout is never touched), a known expected gitlink, and a marker missing, malformed or different.
function staleSha(root, main, path, parent, known) {
  const dir = join(root, path);
  if (!isFull(dir) || lstat(join(dir, ".git"))) return null;
  const expected = expectedGitlink(root, main, path, parent, known);
  return expected && markerOf(dir) !== expected ? expected : null;
}

// Runs `git fetch origin <sha>` in `repo` at most once per (repo, sha) per call.
// Returns "ok" or the reason it did not come: no origin remote, fetch timed out, fetch failed.
function fetchOnce(ctx, repo, sha) {
  const key = `${repo}\0${sha}`;
  if (ctx.fetched.has(key)) return ctx.fetched.get(key);
  let result;
  if (!git(repo, ["config", "--get", "remote.origin.url"])?.trim()) result = "no origin remote";
  else {
    // Without a configured variant git probes the ssh command (`-G`) before the real call: pin it.
    const variant = git(repo, ["config", "--get", "ssh.variant"])?.trim() ? [] : ["-c", "ssh.variant=ssh"];
    const r = spawnSync(
      "git",
      ["-c", "gc.auto=0", "-c", "maintenance.auto=false", ...variant, "fetch", "--no-tags", "--no-recurse-submodules", "origin", sha],
      { cwd: repo, env: fetchEnv(process.env), stdio: "ignore", timeout: ctx.fetchTimeoutMs, killSignal: "SIGKILL" },
    );
    if (r.error?.code === "ETIMEDOUT") result = "fetch timed out";
    else result = r.status === 0 ? "ok" : "fetch failed";
  }
  ctx.fetched.set(key, result);
  return result;
}

// A path that may not be written: absolute, with a `.`/`..`/empty segment or a `.git` one
// (any case), below a symlink of the same commit, or listed twice (a forged tree: the second
// write would land on, or through, the first).
function unsafeEntries(entries) {
  const links = new Set(entries.filter((e) => e.mode === SYMLINK).map((e) => e.path));
  const seen = new Set();
  return entries.some((e) => {
    if (seen.has(e.path)) return true;
    seen.add(e.path);
    if (isAbsolute(e.path) || e.path.includes("\\")) return true;
    const parts = e.path.split("/");
    if (e.path.toLowerCase() === MARKER) return true;
    if (parts.some((s) => s === "" || s === "." || s === ".." || s.toLowerCase() === ".git")) return true;
    return parts.slice(0, -1).some((_, i) => links.has(parts.slice(0, i + 1).join("/")));
  });
}

// Contents of the blobs `shas` through one `git cat-file --batch`; null when one is missing.
function readBlobs(repo, shas) {
  const out = new Map();
  if (shas.length === 0) return out;
  const r = spawnSync("git", ["cat-file", "--batch"], {
    cwd: repo, env: gitEnv(), input: `${shas.join("\n")}\n`, maxBuffer: 1024 * 1024 * 1024,
  });
  if (r.status !== 0) return null;
  const buf = r.stdout;
  let pos = 0;
  for (const sha of shas) {
    const eol = buf.indexOf(0x0a, pos);
    if (eol < 0) return null;
    const [, type, size] = buf.toString("utf8", pos, eol).split(" ");
    if (type !== "blob") return null;
    const start = eol + 1;
    out.set(sha, buf.subarray(start, start + Number(size)));
    pos = start + Number(size) + 1;
  }
  return out;
}

// Writes the tree of commit `sha` of `repo` into `temp` (git objects only, never the principal's
// working tree). Returns { status: "ok", nested } (nested = gitlink path → sha), or
// { status: "missing" } when the commit or an object of it is absent, or { status: "unsafe" }.
function writeTree(repo, sha, temp) {
  const raw = git(repo, ["ls-tree", "-r", "-z", "--full-tree", sha]);
  if (raw === null) return { status: "missing" };
  const entries = raw.split("\0").filter(Boolean).map((rec) => {
    const tab = rec.indexOf("\t");
    const [mode, , obj] = rec.slice(0, tab).split(" ");
    return { mode, obj, path: rec.slice(tab + 1) };
  });
  if (unsafeEntries(entries)) return { status: "unsafe" };
  const blobs = readBlobs(repo, [...new Set(entries.filter((e) => e.mode !== GITLINK).map((e) => e.obj))]);
  if (blobs === null) return { status: "missing" };
  const nested = new Map();
  try {
    mkdirSync(temp, { recursive: true });
    for (const e of entries) {
      const to = join(temp, e.path);
      if (e.mode === GITLINK) {
        mkdirSync(to, { recursive: true });
        nested.set(e.path, e.obj);
        continue;
      }
      mkdirSync(dirname(to), { recursive: true });
      const content = blobs.get(e.obj);
      if (e.mode === SYMLINK) symlinkSync(content.toString("utf8"), to);
      else {
        // `wx`: a blob never follows or overwrites an entry already written (a symlink included).
        writeFileSync(to, content, { flag: "wx" });
        chmodSync(to, e.mode === "100755" ? 0o755 : 0o644);
      }
    }
    writeFileSync(join(temp, MARKER), `${sha}\n`, { flag: "wx" });
  } catch {
    return { status: "unsafe" };
  }
  return { status: "ok", nested };
}

// Materializes commit `sha` of `repo` (the submodule `path` in the principal) into a temp sibling
// of `target`, fetching once when something is missing. Returns { temp, nested } ready to be put
// in place, or null with the reason in `warnings`; nothing is left behind on failure.
function materialize(ctx, path, repo, sha, target, warnings) {
  const temp = tempSibling(target);
  let reason = "incomplete object";
  for (let attempt = 0; attempt < 2; attempt++) {
    let r;
    try {
      r = writeTree(repo, sha, temp);
    } catch {
      r = { status: "unsafe" };
    }
    if (r.status === "ok") return { temp, nested: r.nested };
    rmSync(temp, { recursive: true, force: true });
    if (r.status === "unsafe") {
      warnings.push(`${path}: unsafe path in commit ${sha.slice(0, 7)} — nothing materialized`);
      return null;
    }
    if (attempt === 0) {
      const f = fetchOnce(ctx, repo, sha);
      if (f !== "ok") {
        reason = f;
        break;
      }
    }
  }
  warnings.push(`${path}: commit ${sha.slice(0, 7)} unavailable in the main checkout (${reason}) — run \`git -C <main>/${path} fetch origin ${sha}\``);
  return null;
}

// Moves the finished temp dir onto `target`; true when it is in place.
function place(temp, target) {
  try {
    renameSync(temp, target);
    return true;
  } catch {
    // The target holds only a `.git`: move the entries one by one.
    try {
      if (isRealDir(target) && !isFull(target)) {
        for (const n of entriesOf(temp)) renameSync(join(temp, n), join(target, n));
        rmSync(temp, { recursive: true, force: true });
        return true;
      }
    } catch {
      // fall through
    }
    rmSync(temp, { recursive: true, force: true });
    return false;
  }
}

// A call that fell between the two renames of a swap left `p` absent and its old copy at
// `.<name>.tmp-old-*`: put it back before anything else.
function recoverOld(target) {
  if (lstat(target)) return;
  const prefix = `.${basename(target)}.tmp-old-`;
  const old = entriesOf(dirname(target)).find((n) => n.startsWith(prefix));
  if (!old) return;
  try {
    renameSync(join(dirname(target), old), target);
  } catch {
    // left as it is
  }
}

// Files of `dir` (relative paths).
function filesOf(dir, prefix = "") {
  const out = [];
  for (const name of entriesOf(dir)) {
    const rel = prefix ? `${prefix}/${name}` : name;
    if (lstat(join(dir, name))?.isDirectory()) out.push(...filesOf(join(dir, name), rel));
    else out.push(rel);
  }
  return out;
}

// The lstat of `rel` (a `/` path) below the copy `base` when every folder on the way is a real
// one, else null. A copy holds symlinks (its commit's, or left by hand) that may lead anywhere —
// outside the tree, into the principal — so a path of a copy is never resolved through one.
function lstatBelow(base, rel) {
  const parts = rel.split("/");
  let dir = base;
  for (const part of parts.slice(0, -1)) {
    dir = join(dir, part);
    if (!isRealDir(dir)) return null;
  }
  return lstat(join(dir, parts[parts.length - 1]));
}

// Moves the nested copy `name` of the old copy `old` (a full, real folder reached without crossing
// a symlink) onto the empty folder the materialization left for that submodule in `target`, in one
// rename (an empty folder is replaced whole, so no crash leaves it absent). Anything else stays in
// the old copy, and so counts as discarded; the walk then fills the submodule from its gitlink.
function carry(old, target, name) {
  const from = join(old, name);
  if (lstatBelow(old, name)?.isDirectory() !== true || !isFull(from)) return;
  try {
    renameSync(from, join(target, name));
  } catch {
    // `from` stays in the old copy
  }
}

// A file or link of the old copy survives the swap when the new copy has a file or link at the same
// path, reached through its own real folders (not a folder now, not behind a link of the new copy).
function keptBy(target, file) {
  const st = lstatBelow(target, file);
  return st !== null && !st.isDirectory();
}

// True when a folder below `dir` (any depth) has a `.git` entry: a real checkout, maybe with local work.
function hasNestedCheckout(dir) {
  for (const name of entriesOf(dir)) {
    if (name === ".git") continue;
    const p = join(dir, name);
    if (!lstat(p)?.isDirectory()) continue;
    if (lstat(join(p, ".git")) || hasNestedCheckout(p)) return true;
  }
  return false;
}

// Swaps the stale copy at `target` for `built.temp`: old → `.tmp-old`, temp → target, each nested
// copy of the old one carried into its submodule folder of the new one (the walk then checks it
// against the new gitlink, so its local files are kept or named by its own swap), old removed.
// Any failure leaves the old copy whole and removes the call's own folders. True on swap.
function swap(ctx, path, target, built, warnings) {
  const rename = ctx.renameFn;
  const old = join(dirname(target), `.${basename(target)}.tmp-old-${process.pid}-${randomBytes(3).toString("hex")}`);
  const fail = () => {
    rmSync(built.temp, { recursive: true, force: true });
    warnings.push(`${path}: swap failed — old copy kept`);
    return false;
  };
  if (hasNestedCheckout(target)) return fail();
  try {
    rename(target, old);
  } catch {
    return fail();
  }
  try {
    rename(built.temp, target);
  } catch {
    try {
      renameSync(old, target);
    } catch {
      // the next call restores `.tmp-old-*`
    }
    return fail();
  }
  for (const name of built.nested.keys()) carry(old, target, name);
  const discarded = filesOf(old)
    .filter((f) => basename(f) !== MARKER && !keptBy(target, f))
    .sort();
  rmSync(old, { recursive: true, force: true });
  if (discarded.length > 0) {
    const more = discarded.length > 20 ? ` (+${discarded.length - 20})` : "";
    warnings.push(`${path}: discarded in the swap: ${discarded.slice(0, 20).join(", ")}${more}`);
  }
  return true;
}

function fillSubmodules(root, main, done, warnings, ctx) {
  const known = new Map();
  walkSubmodules(root, main, (path, parent) => {
    const target = join(root, path);
    recoverOld(target);
    const repo = join(main, path);
    if (isFull(target)) {
      const sha = ctx.replaceStale ? staleSha(root, main, path, parent, known) : null;
      if (!sha || !isFull(repo) || !ownRepo(repo)) return true;
      const built = materialize(ctx, path, repo, sha, target, warnings);
      if (built && swap(ctx, path, target, built, warnings)) {
        done.push(path);
        for (const [name, nsha] of built.nested) known.set(`${path}/${name}`, nsha);
      }
      return true;
    }
    if (!isRealDir(target) || !isFull(repo)) return false;
    if (!ownRepo(repo)) {
      warnings.push(`${path}: no git repository of its own in the main checkout — nothing materialized`);
      return false;
    }
    let sha = expectedGitlink(root, main, path, parent, known);
    const unknown = !sha;
    if (unknown) sha = git(repo, ["rev-parse", "HEAD"])?.trim();
    if (!sha) return false;
    const built = materialize(ctx, path, repo, sha, target, warnings);
    if (!built) return false;
    if (!place(built.temp, target)) return isFull(target);
    done.push(path);
    if (unknown) warnings.push(`${path}: unknown gitlink — materialized HEAD ${sha.slice(0, 7)} of the main checkout`);
    for (const [name, nsha] of built.nested) known.set(`${path}/${name}`, nsha);
    return true;
  });
}

// Where a link for the principal's entry points: its own relative target when
// that resolves inside the principal and outside the modules dir (so it
// resolves inside the tree too), else the principal's entry itself.
function linkTarget(main, mainNm, entry) {
  try {
    const target = readlinkSync(entry);
    if (!isAbsolute(target)) {
      const resolved = resolve(dirname(entry), target);
      const inMain = relative(main, resolved);
      const inNm = relative(mainNm, resolved);
      const outside = (r) => r === ".." || r.startsWith(`..${sep}`) || isAbsolute(r);
      if (!outside(inMain) && outside(inNm)) return target;
    }
  } catch {
    // not a symlink
  }
  return entry;
}

// Fills `dest` (a modules dir or a scope inside it) from the principal's `src`,
// creating only what is not there: a copy entry as a real copy, a scope as a
// real dir filled the same way, any other entry as a link. What is there is
// kept — the links that stood in the way are gone already (`unshare`).
function fillModules(ctx, dest, src, prefix) {
  for (const name of entriesOf(src)) {
    const rel = prefix ? `${prefix}/${name}` : name;
    const from = join(src, name);
    const to = join(dest, name);
    const st = lstat(to);
    const scope = name.startsWith("@") && isRealDir(from);
    if (st) {
      if (scope && st.isDirectory()) fillModules(ctx, to, from, rel);
      continue;
    }
    ctx.changed = true;
    if (ctx.copy.includes(rel)) {
      cpSync(from, to, { recursive: true, verbatimSymlinks: true });
      ctx.copied = true;
    } else if (scope) {
      mkdirSync(to, { recursive: true });
      fillModules(ctx, to, from, rel);
    } else symlinkSync(linkTarget(ctx.main, ctx.mainNm, from), to);
  }
}

// Removes, for each gap `checkEnv` reports in the real modules dir `nm`, the
// first link on its path: a link where the tree needs its own copy, or one
// that hides entries the tree cannot resolve. Only links go (R-1); the fill
// then creates what is missing. True when something was removed.
function unshare(nm, mainNm, copy) {
  const { shared, absent } = modulesGaps(nm, mainNm, copy);
  let removed = false;
  for (const gap of [...shared, ...absent]) {
    const link = firstLink(nm, gap);
    if (link) {
      unlinkSync(link);
      removed = true;
    }
  }
  return removed;
}

function prepareModules(root, main, run, done, warnings) {
  for (const { dir, local } of moduleDirs(root, main, undefined)) {
    const nm = join(root, dir, MODULES);
    const mainNm = join(main, dir, MODULES);
    const ctx = { main, mainNm, copy: local?.copy ?? [], changed: false, copied: false };
    if (isLink(nm)) {
      unlinkSync(nm);
      ctx.changed = true;
    } else if (isRealDir(nm) && unshare(nm, mainNm, ctx.copy)) {
      ctx.changed = true;
    }
    if (!lstat(nm)) {
      const temp = tempSibling(nm);
      try {
        mkdirSync(temp, { recursive: true });
        fillModules(ctx, temp, mainNm, "");
        if (!place(temp, nm)) continue;
      } catch {
        rmSync(temp, { recursive: true, force: true });
        continue;
      }
    } else if (isRealDir(nm)) {
      fillModules(ctx, nm, mainNm, "");
    }
    if (ctx.changed) done.push(`${dir}/${MODULES}`);
    if (ctx.copied && local?.after) {
      let label;
      try {
        const res = run(local.after.split(" "), root);
        const status = res?.status;
        label = status === 0 ? null : String(status ?? null);
      } catch {
        label = "?";
      }
      if (label !== null) warnings.push(`${local.after} failed (exit ${label})`);
    }
  }
}

const spawnRun = (argv, cwd) => {
  const r = spawnSync(argv[0], argv.slice(1), { cwd, stdio: "ignore", timeout: 120000 });
  return { status: r.status };
};

export function prepareEnv(
  root,
  { main = mainRoot(root), run = spawnRun, replaceStale = false, fetchTimeoutMs = FETCH_TIMEOUT_MS, renameFn = renameSync,
    writePorts = writeWorktreePorts } = {},
) {
  const done = [];
  const warnings = [];
  if (resolve(root) !== resolve(main)) {
    fillSubmodules(root, main, done, warnings, { fetched: new Map(), fetchTimeoutMs, replaceStale, renameFn });
    prepareModules(root, main, run, done, warnings);
    try {
      const res = writePorts(root, { main });
      if (res?.written) done.push(".env");
      if (res?.warning) warnings.push(res.warning);
    } catch {
      warnings.push("could not write the ports to .env");
    }
  }
  return { done, warnings, missing: checkEnv(root, { main }).missing };
}

// ------------------------------------------------------------------ cli

export function cli(argv) {
  const root = findRoot(process.cwd());
  const out = argv.includes("--prepare") ? prepareEnv(root, { replaceStale: argv.includes("--replace-stale") }) : checkEnv(root, {});
  process.stdout.write(`${JSON.stringify(out)}\n`);
  // A hook ends by returning (hooks-no-process-exit): the output drains first.
  process.exitCode = out.missing.length === 0 ? 0 : 1;
}

import { runAsMain } from "./run-as-main.mjs";
const mainArgv1 = process.argv[1];
const mainUrl = import.meta.url;
if (runAsMain(mainArgv1, mainUrl)) cli(process.argv.slice(2));
