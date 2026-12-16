// sync — the work behind `wf.mjs sync` (hotfix sync-development-at-gate).
//
// After `tests`, an item could not receive `development`: lock-restore puts
// back every locked test a `git merge development` brings (AC-44.m treats
// "equal to development" as no excuse, because a loose `git checkout
// development -- <test>` looks the same), and `round retry` only accepts
// config. `sync` is the one way in: a REAL merge of `refs/heads/development`
// (so the fork point moves and gate-diff's base rule keeps development's part
// out of the item's diff), with the lock told what the merge brought:
//
//   - a locked test the item never changed (protected blob = blob at the old
//     fork point) whose merged content is the tip of development's → accepted:
//     the lock's restore reference takes the new blob;
//   - any other locked test the merge changed (both sides touched it and git
//     merged it clean) → the item's protected version goes back, in the merge
//     commit too, and the path is listed for the test-owner (on the page);
//   - a loose checkout of a test is not a sync: lock-restore still reverts it.
//
// The lock is consulted only at the stages where it applies (`implementation`,
// `validation`); elsewhere the merge result stands. A locked test the item
// changed that development moved or deleted refuses the sync.
//
// An open round whose photograph still equals the tree (no code changed since
// `round start`) is photographed again with its new fork point and HEAD — no
// round and no retry is spent; with fixes already made after the photograph it
// is left alone, and the next `round start` compares under the base rule.
// Refused with nothing changed: no `development`, a dirty tree (the item doc
// aside), a live gate-mutate of this worktree, a git conflict (aborted).

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { protectedVersions, readStateList, writeStateList, PROTECTED_TESTS, baseOf } from "./state.mjs";
import { snapshotTree, driftSince, forkBase, headNow } from "./gate-diff.mjs";
import { L, reEsc } from "./locale.mjs";

// The branch the item syncs with: its base (state.mjs › itemBase) — `development`, or the base a
// /hotfix recorded.
const NO_BLOB = "0".repeat(40);
const STRYKER_CONFIG = /(^|\/)stryker[^/]*\.config\.[^/]*$/;

function run(root, args, { env = {}, input } = {}) {
  const r = spawnSync("git", args, { cwd: root, env: { ...process.env, ...env }, input, maxBuffer: 256 * 1024 * 1024 });
  return { ok: r.status === 0, out: r.stdout ?? Buffer.alloc(0), err: String(r.stderr ?? "").trim() };
}
function text(root, args, opts) {
  const r = run(root, args, opts);
  if (!r.ok) throw new Error(`git ${args.join(" ")} failed: ${r.err}`);
  return r.out.toString("utf8");
}

// The bytes of a blob; a blob that does not read throws (never an empty file).
function blob(root, sha) {
  const r = run(root, ["cat-file", "blob", sha]);
  if (!r.ok) throw new Error(`git cat-file blob ${sha} failed: ${r.err}`);
  return r.out;
}

// path → { mode, sha } of every entry of a tree-ish.
function treeEntries(root, tree) {
  const out = new Map();
  for (const entry of text(root, ["ls-tree", "-r", "-z", tree]).split("\0")) {
    const m = /^(\d+) \w+ ([0-9a-f]+)\t([\s\S]+)$/.exec(entry);
    if (m) out.set(m[3], { mode: m[1], sha: m[2] });
  }
  return out;
}

// Every path that differs between two trees → its entry on the `b` side
// (mode "000000" = absent there). Renames are a delete and an add.
function treeChanges(root, a, b) {
  const out = new Map();
  const parts = text(root, ["diff-tree", "-r", "-z", "--no-renames", a, b]).split("\0");
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const meta = /^:\d+ (\d+) [0-9a-f]+ ([0-9a-f]+) /.exec(parts[i]);
    if (meta) out.set(parts[i + 1], { mode: meta[1], sha: meta[2] });
  }
  return out;
}
const gone = (entry) => /^0+$/.test(entry.mode);

// Paths `git status` reports (tracked changes and untracked files), a rename as both names.
function statusPaths(root) {
  const parts = text(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]).split("\0");
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (!e) continue;
    out.push(e.slice(3));
    if (e[0] === "R" || e[0] === "C") out.push(parts[++i]);
  }
  return out;
}

// `ref` with each accepted path at the blob the merge brought (or without it).
function treeWith(root, ref, accepted) {
  const dir = mkdtempSync(join(tmpdir(), "sync-ref-"));
  try {
    const env = { GIT_INDEX_FILE: join(dir, "index") };
    text(root, ["read-tree", ref], { env });
    // Removals first: a path that becomes a directory (or the reverse) is freed before its new entry.
    const records = [
      ...accepted.filter((a) => gone(a.entry)).map((a) => `0 ${NO_BLOB}\t${a.path}`),
      ...accepted.filter((a) => !gone(a.entry)).map((a) => `${a.entry.mode} ${a.entry.sha}\t${a.path}`),
    ];
    text(root, ["update-index", "--add", "--replace", "-z", "--index-info"], { env, input: records.map((r) => `${r}\0`).join("") });
    return text(root, ["write-tree"], { env }).trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The stages at which tests are read-only (state.mjs `lockApplies`): at any
// other one — `tests` after a rewind, `docs` — the lock has no say over what a
// merge does to a test, and the next `stage implementation` photographs anew.
const LOCKED_STAGES = ["implementation", "validation"];

// What the merge did to the locked tests:
// { accepted: [{ path, entry }], kept: [{ path, content }], moved: [path] }.
function judgeLocked(root, state, changed, from, tip) {
  const lock = state.testLock;
  const ref = lock?.restoreRef ?? lock?.snapshot;
  const none = { ref: null, accepted: [], kept: [], moved: [], versions: new Map() };
  if (!lock || !LOCKED_STAGES.includes(state.stage) || typeof ref !== "string" || !ref) return none;
  const files = new Set(lock.files ?? []);
  const touched = [...changed].filter(([path]) => files.has(path));
  const versions = protectedVersions(root);
  if (!touched.length) return { ...none, ref, versions };
  const [refTree, base, dev] = [ref, from, tip].map((t) => treeEntries(root, t));
  const accepted = [];
  const kept = [];
  const moved = [];
  for (const [path, entry] of touched) {
    const version = versions.get(path);
    const held = version?.sha ?? refTree.get(path)?.sha;
    // A test written after the reference and never edited by the owner has no version to go back to.
    if (!held) continue;
    const now = gone(entry) ? null : entry.sha;
    if (now === held) continue;
    if (held === (base.get(path)?.sha ?? null) && now === (dev.get(path)?.sha ?? null)) accepted.push({ path, entry });
    // Development moved (git carried the item's change to the new path) or deleted a test the
    // item changed: writing it back would leave the test at two paths.
    else if (gone(entry)) moved.push(path);
    else kept.push({ path, content: version ? Buffer.from(version.content, "base64") : blob(root, held) });
  }
  return { ref, accepted, kept, moved, versions };
}

const refuse = (refused) => ({ refused });

// Merges `development` into the item's branch. Returns { refused } (nothing
// changed), { sync: "up-to-date" }, or what `wf.mjs sync` writes in the state:
// { sync: "merged", from, to, head, accepted, kept, restoreRef, round, premutateDropped }.
export async function syncDevelopment(root, state) {
  const base = baseOf(root);
  const tipRev = run(root, ["rev-parse", "-q", "--verify", `refs/heads/${base}^{commit}`]);
  if (!tipRev.ok) return refuse(`sync: there is no branch \`${base}\` to merge`);
  const to = tipRev.out.toString("utf8").trim();
  const from = forkBase(root);
  if (!from) return refuse(`sync: HEAD and \`${base}\` share no commit`);
  if (from === to) return { sync: "up-to-date", from, to };

  const itemDoc = state.artifacts?.doc ?? null;
  const dirty = statusPaths(root).filter((p) => p !== itemDoc);
  if (dirty.length)
    return refuse(`sync needs a clean tree — commit the item's work first: ${dirty.slice(0, 10).join(", ")}${dirty.length > 10 ? ` (+${dirty.length - 10})` : ""}`);

  // A Stryker run mutates the sources in place: merging under it would commit
  // nothing wrong but leave its restore fighting the merge.
  const { takeWorktreeLock } = await import("./gate-mutate.mjs");
  const lock = takeWorktreeLock(root, { mode: "sync" });
  if (!lock.ok)
    return refuse(
      `sync: gate-mutate is running in this worktree (pid ${lock.holder.pid}, ${lock.holder.mode}, since ${lock.holder.since}) — wait for it to finish; nothing was changed`
    );
  try {
    return merge(root, state, from, to, base);
  } finally {
    lock.release();
  }
}

function merge(root, state, from, to, base) {
  const beforeTree = text(root, ["rev-parse", "HEAD^{tree}"]).trim();
  // The open round's photograph is taken again only when it still shows the
  // tree: a fix made after it belongs to the NEXT round's diff.
  const gate = state.gate;
  const photograph = state.stage === "validation" && gate?.round > 0 ? gate.snapshots?.[gate.round - 1] : null;
  let roundClean = false;
  try {
    roundClean = Boolean(photograph) && driftSince(root, photograph).length === 0;
  } catch {
    roundClean = false;
  }

  const abort = (why) => {
    run(root, ["merge", "--abort"]);
    return refuse(`${why} — the merge was aborted, nothing was changed`);
  };
  const merged = run(root, ["merge", "--no-ff", "--no-commit", `refs/heads/${base}`]);
  if (!merged.ok) {
    const conflicts = run(root, ["diff", "--name-only", "--diff-filter=U", "-z"]).out.toString("utf8").split("\0").filter(Boolean);
    return abort(conflicts.length ? `sync: the merge of ${base} conflicts in ${conflicts.join(", ")}` : `sync: git merge failed: ${merged.err}`);
  }

  let judged;
  let changed;
  try {
    changed = treeChanges(root, beforeTree, text(root, ["write-tree"]).trim());
    judged = judgeLocked(root, state, changed, from, to);
    if (judged.moved.length)
      return abort(`sync: ${base} moved or deleted a locked test the item changed: ${judged.moved.sort().join(", ")}`);
    for (const { path, content } of judged.kept) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
      text(root, ["add", "--", path]);
    }
    text(root, ["commit", "-q", "--no-edit"]);
  } catch (e) {
    return abort(`sync: ${e.message}`);
  }

  // From here the merge is committed: the lock learns what it brought.
  const acceptedPaths = judged.accepted.map((a) => a.path).sort();
  let restoreRef = null;
  if (judged.accepted.length) {
    restoreRef = treeWith(root, judged.ref, judged.accepted);
    // An owner version that equalled the old base no longer says what the file holds.
    if (acceptedPaths.some((p) => judged.versions.has(p)))
      writeStateList(root, PROTECTED_TESTS, readStateList(root, PROTECTED_TESTS).filter((e) => !acceptedPaths.includes(e?.file)));
  }
  const round = roundClean ? { snapshot: snapshotTree(root), base: forkBase(root), head: headNow(root) } : null;
  return {
    sync: "merged",
    base,
    from,
    to,
    head: headNow(root),
    accepted: acceptedPaths,
    kept: judged.kept.map((k) => k.path).sort(),
    restoreRef,
    round,
    premutateDropped: Boolean(gate?.premutate) && [...changed.keys()].some((p) => STRYKER_CONFIG.test(p)),
  };
}

// The item doc with `row` after the last row of the `Gate rounds` table,
// or null when the doc has no such table (a /hotfix doc).
export function withSyncRow(doc, row) {
  const lines = String(doc).split("\n");
  const title = new RegExp(`^#{2,3}\\s+${reEsc(L("heading.gateRounds"))}\\s*$`);
  const heading = lines.findIndex((l) => title.test(l));
  if (heading === -1) return null;
  let last = -1;
  for (let i = heading + 1; i < lines.length && !/^#{1,3}\s/.test(lines[i]); i++) if (lines[i].trim().startsWith("|")) last = i;
  if (last === -1) return null;
  lines.splice(last + 1, 0, row);
  return lines.join("\n");
}

const short = (sha) => String(sha ?? "").slice(0, 9);

// The table row of one sync (six cells; the first is not a number, so the
// page never counts it as a finding).
export function syncRow(r, roundNumber) {
  const outcome = [
    `${r.accepted.length} locked test(s) accepted`,
    `${r.kept.length} pending for the test owner`,
    ...(r.round ? [`round ${roundNumber} re-photographed`] : []),
    ...(r.premutateDropped ? ["premutate dropped"] : []),
  ].join("; ");
  return `| sync | \`${r.base ?? "development"}\` ${short(r.from)}→${short(r.to)} merged at ${short(r.head)} | — | — | — | ${outcome} |`;
}
