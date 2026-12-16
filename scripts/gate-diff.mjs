#!/usr/bin/env node
// gate-diff — what the previous gate round's fixes changed, and whether they
// weakened a test. Rounds ≥2 of the validation gate review only this diff
// (pipeline.md, "Validation gate").
//
//   node .claude/hooks/gate-diff.mjs lines      # fix diff: files + new-line ranges
//   node .claude/hooks/gate-diff.mjs weakened   # tests weakened by the fixes; exit 1 if unjustified (an unlocked file is justified)
//   node .claude/hooks/gate-diff.mjs hunks      # the fix diff as text, 20 lines of context (same window as `lines`)
//
// All compare the round photographs `wf.mjs round start` stores in the item
// state: round N's fix diff is photograph N-1 → photograph N. Both exit 2 when
// the tree changed outside docs/ after `round start` (the photograph is stale).
//
// Base rule (fix gate-followups, Defeito 4): every photograph carries the fork
// point of its moment (`gate.bases`, `testLock.base`) and its HEAD
// (`gate.heads`, `testLock.head`). In a window whose two photographs have
// different, non-null bases — `development` was merged in between, by a merge
// commit, a fast-forward or a rebase — a path the item had not changed at the
// `from` photograph is compared from the new base to `to` (windowFrom);
// `weakened` lists the ones `development` changed between the bases under
// `viaMerge`. A path the item had changed, a path its own commits touched
// before the base moved (the merge may have brought the item's own change
// back), or any window without two different bases, compares as before.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, existsSync, copyFileSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { findRoot, readState, classifyPath, stateDir, isLegacy, protectedVersions, removedBySpec, baseOf } from "./state.mjs";
import { exitAfterFlush } from "./exit-after-flush.mjs";
import { loadPackages, packageDirOf } from "./packages.mjs";
import { L } from "./locale.mjs";

function git(root, args, env = {}, input = undefined) {
  const r = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, ...env },
    maxBuffer: 256 * 1024 * 1024,
    input,
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${(r.stderr || "").trim()}`);
  return r.stdout;
}

// Photograph the working tree — tracked edits plus untracked files, minus
// ignored ones — as a git tree object. It goes through a throwaway COPY of the
// index: the real one is never touched, and the copy keeps git's stat cache so
// unchanged files are not re-hashed.
//
// The copy keeps the real index's mtime too. Git compares stat here in whole
// seconds; an entry whose mtime second equals the index file's is "racily
// clean", and git re-reads its content. A fresh mtime on the copy switches that
// off, and a same-size edit made in the same second as the entry was
// photographed as unchanged (fix gate-deferred, cause 4).
// `fsImpl` lets a test spy on the index copy (it pins stat-before-copy at this
// call site, not only inside the helper); callers pass nothing.
export function snapshotTree(root, fsImpl) {
  const dir = mkdtempSync(join(tmpdir(), "gate-idx-"));
  const tmpIndex = join(dir, "index");
  try {
    let realIndex = git(root, ["rev-parse", "--git-path", "index"]).trim();
    if (!isAbsolute(realIndex)) realIndex = resolve(root, realIndex);
    if (existsSync(realIndex)) copyIndexKeepingMtime(realIndex, tmpIndex, fsImpl);
    const env = { GIT_INDEX_FILE: tmpIndex };
    git(root, ["add", "-A"], env);
    return git(root, ["write-tree"], env).trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Copy the index and give the copy the real index's times. Stat BEFORE the
// copy (fix gate-minors, M6): if another git process swaps the index in
// between, the copy gets OLDER times, so git treats more entries as racy —
// the safe direction. Copy-then-stat could stamp old content with a newer
// mtime. The fs functions are injectable so the order can be pinned.
export function copyIndexKeepingMtime(src, dst, fs = { statSync, copyFileSync, utimesSync }) {
  const st = fs.statSync(src);
  fs.copyFileSync(src, dst);
  fs.utimesSync(dst, st.atime, st.mtime);
}

// What differs between a photograph and the tree now, as drift: every path outside
// docs/ and the docs that count as code (`codeDocs`). Writing the round table in the
// item doc (`artifacts.doc` of the state, the path of now) is expected during a round
// and never drift; any other change means the round's photograph no longer shows
// what is reviewed. `failClosed` is the reason `codeDocs` could not tell (every doc
// then counts), or null.
export function driftReport(root, to) {
  const now = snapshotTree(root);
  if (now === to) return { paths: [], failClosed: null };
  const changed = git(root, ["-c", "core.quotePath=false", "diff", "--no-renames", "--name-only", "-z", to, now])
    .split("\0")
    .filter(Boolean);
  const itemDoc = readState(root)?.artifacts?.doc ?? null;
  const docs = changed.filter((p) => p.startsWith("docs/") && p !== itemDoc);
  const verdict = codeDocs({ root, paths: docs, trees: [to, now] });
  const code = new Set(verdict.code);
  return { paths: changed.filter((p) => !p.startsWith("docs/") || code.has(p)), failClosed: verdict.failClosed };
}

export function driftSince(root, to) {
  return driftReport(root, to).paths;
}

// ------------------------------------------------------------ codeDocs

// Which `docs/…` paths count as code: those a `docs/…` token of some versioned package file cites,
// in either tree. Both trees are read from the git object store (never the disk), as bytes.

// Whether a tree path is a package file, by the registry's rule of paths (packageDirOf: by the path
// alone, so a package only one of the two trees holds counts too, and an unregistered one fails
// closed) — a file under its package dir, of no submodule entry: the submodule's files live in
// another repository.
function packageFiles(root) {
  const outside = new Set(loadPackages(root).entries.filter((e) => e.kind === "submodule").map((e) => e.dir));
  return (path) => {
    const dir = packageDirOf(path);
    if (!dir || outside.has(dir)) return false;
    return path.startsWith(`${dir}/`);
  };
}
// What ends a `docs/…` token (a space does not: a doc name may hold one).
const TOKEN_STOP = /['"`()<>,;|\\:#{}[\]*?=&!\r\n\t]/;
const MAX_RUN = 300;

const byCodePoint = (a, b) => {
  const x = Array.from(a);
  const y = Array.from(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i].codePointAt(0) - y[i].codePointAt(0);
    if (d) return d;
  }
  return x.length - y.length;
};
const unique = (list) => [...new Set(list)].sort(byCodePoint);

// Adds the `docs/…` tokens of one text to `tokens`; returns true on a template right after `docs/`.
function collectTokens(text, tokens) {
  if (!text.includes("docs")) return false;
  let template = false;
  const add = (t) => {
    const trimmed = t.replace(/[./]+$/, "");
    if (trimmed.startsWith("docs/") && trimmed.length > 5) tokens.add(trimmed);
  };
  for (let at = text.indexOf("docs/"); at !== -1; at = text.indexOf("docs/", at + 1)) {
    if (text.startsWith("${", at + 5)) {
      template = true;
      continue;
    }
    let end = at + 5;
    while (end < text.length && end - at < MAX_RUN && !TOKEN_STOP.test(text[end]) && !(text[end] === "$" && text[end + 1] === "{")) end++;
    const run = text.slice(at, end);
    add(run);
    for (let sp = run.indexOf(" "); sp !== -1; sp = run.indexOf(" ", sp + 1)) add(run.slice(0, sp));
  }
  // consecutive literal segments: join(root, 'docs', 'knowledge', 'a.md') → docs/knowledge/a.md
  if (/(['"`])docs\1\s*,\s*`\$\{/.test(text)) template = true;
  for (const m of text.matchAll(/(['"`])docs\1((?:\s*,\s*(['"`])[^'"`\n$\\]*\3)+)/g)) {
    const segs = [...m[2].matchAll(/(['"`])([^'"`\n$\\]*)\1/g)].map((x) => x[2]).filter((x) => x);
    add(["docs", ...segs].join("/"));
  }
  return template;
}

// Reads the blobs of `shas` with one `git cat-file --batch`: a Map sha → Buffer, or the first sha
// git could not read.
function readBlobs(root, shas) {
  const out = new Map();
  if (!shas.length) return { blobs: out, bad: null };
  const r = spawnSync("git", ["cat-file", "--batch"], { cwd: root, input: `${shas.join("\n")}\n`, maxBuffer: 1 << 30 });
  if (r.error || !Buffer.isBuffer(r.stdout)) return { blobs: out, bad: shas[0] };
  const buf = r.stdout;
  let pos = 0;
  for (const sha of shas) {
    const nl = buf.indexOf(10, pos);
    if (nl === -1) return { blobs: out, bad: sha };
    const head = buf.toString("latin1", pos, nl).split(" ");
    if (head[1] !== "blob") return { blobs: out, bad: sha };
    const size = Number(head[2]);
    if (!Number.isInteger(size) || nl + 1 + size > buf.length) return { blobs: out, bad: sha };
    out.set(sha, buf.subarray(nl + 1, nl + 1 + size));
    pos = nl + 1 + size + 1;
  }
  return { blobs: out, bad: null };
}

// `trees` = [before, after], two 40-hex shas. Fail closed (every `docs/…` path of `paths` is code)
// on a template right after `docs/`, an object git cannot read, or a bad `trees`.
export function codeDocs({ root, paths, trees }) {
  const list = Array.isArray(paths) ? paths.filter((p) => typeof p === "string") : [];
  const unsafe = list.filter((p) => isAbsolute(p) || p.split("/").includes(".."));
  const docs = list.filter((p) => p.startsWith("docs/") && !unsafe.includes(p));
  const failed = (failClosed) => ({ code: unique([...unsafe, ...docs]), failClosed });
  if (!docs.length) return { code: unique(unsafe), failClosed: null };
  if (!Array.isArray(trees) || trees.length !== 2 || !trees.every((t) => /^[0-9a-f]{40}$/.test(t))) return failed("bad-trees");

  const where = new Map(); // sha → first package path holding it
  const isPackageFile = packageFiles(root);
  for (const tree of trees) {
    const r = spawnSync("git", ["ls-tree", "-r", "-z", tree], { cwd: root, maxBuffer: 1 << 30 });
    if (r.status !== 0 || !Buffer.isBuffer(r.stdout)) return failed(`unreadable: ${tree}`);
    for (const entry of r.stdout.toString("utf8").split("\0")) {
      const tab = entry.indexOf("\t");
      if (tab === -1) continue;
      const [mode, type, sha] = entry.slice(0, tab).split(" ");
      const path = entry.slice(tab + 1);
      if (type !== "blob" || mode === "120000" || !isPackageFile(path)) continue;
      if (!where.has(sha)) where.set(sha, path);
    }
  }
  const { blobs, bad } = readBlobs(root, [...where.keys()]);
  if (bad) return failed(`unreadable: ${where.get(bad) ?? bad}`);

  const tokens = new Set();
  let template = false;
  for (const buf of blobs.values()) if (collectTokens(buf.toString("utf8"), tokens)) template = true;
  if (template) return failed("template");

  const cited = docs.filter((p) => {
    for (let i = p.indexOf("/", 5); i !== -1; i = p.indexOf("/", i + 1)) if (tokens.has(p.slice(0, i))) return true;
    return tokens.has(p);
  });
  return { code: unique([...unsafe, ...cited]), failClosed: null };
}

// ------------------------------------------------------------ the base rule

const SHA = /^[0-9a-f]{40}$/;
const isSha = (v) => typeof v === "string" && SHA.test(v);
const NO_BLOB = "0".repeat(40);

// The fork point of this moment: `git merge-base HEAD development`, or null
// when the command fails or prints nothing (no `development`, no common
// ancestor). The branch is named by its full ref: a tag called `development`
// would otherwise win the short name.
export function forkBase(root) {
  const r = spawnSync("git", ["merge-base", "HEAD", `refs/heads/${baseOf(root)}`], { cwd: root, encoding: "utf8" });
  const sha = r.status === 0 ? r.stdout.trim() : "";
  return isSha(sha) ? sha : null;
}

// The commit HEAD points at, or null (no commit, or git fails). Every
// photograph records it next to its base (`testLock.head`, `gate.heads`): it
// is the anchor that proves the branch reflog covers the window (fix
// gate-followups, gate round 2).
export function headNow(root) {
  const r = spawnSync("git", ["rev-parse", "-q", "--verify", "HEAD^{commit}"], { cwd: root, encoding: "utf8" });
  const sha = r.status === 0 ? r.stdout.trim() : "";
  return isSha(sha) ? sha : null;
}

// A recorded base (or head): a sha, or null for anything else (absent, null, garbage).
export const baseAt = (list, i) => (Array.isArray(list) && Number.isInteger(i) && i >= 0 && isSha(list[i]) ? list[i] : null);

// The bases and heads of roundPair's two photographs, in the same shape of
// state: round 1 pairs the lock photograph (`testLock.base`, `testLock.head`)
// with the first round's (`gate.bases[0]`, `gate.heads[0]`); round N ≥ 2
// pairs position N-2 with N-1. A state without the fields reads as "none"
// (null).
export function roundBases(state) {
  const gate = state?.gate || {};
  const round = gate.round || 0;
  const lock = state?.testLock;
  if (round === 1)
    return {
      fromBase: isSha(lock?.base) ? lock.base : null,
      toBase: baseAt(gate.bases, 0),
      fromHead: isSha(lock?.head) ? lock.head : null,
      toHead: baseAt(gate.heads, 0),
    };
  if (round < 2) return { fromBase: null, toBase: null, fromHead: null, toHead: null };
  return {
    fromBase: baseAt(gate.bases, round - 2),
    toBase: baseAt(gate.bases, round - 1),
    fromHead: baseAt(gate.heads, round - 2),
    toHead: baseAt(gate.heads, round - 1),
  };
}

// Every path that differs between two tree-ishes → its entry on the `b` side
// ({ mode, sha }; mode "000000" = absent there). Renames are a delete and an add.
function treeChanges(root, a, b) {
  const out = new Map();
  const parts = git(root, ["diff-tree", "-r", "-z", "--no-renames", a, b]).split("\u0000");
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const meta = /^:\d+ (\d+) [0-9a-f]+ ([0-9a-f]+) /.exec(parts[i]);
    if (meta) out.set(parts[i + 1], { mode: meta[1], sha: meta[2] });
  }
  return out;
}

const resolvesToTree = (root, rev) =>
  spawnSync("git", ["rev-parse", "-q", "--verify", `${rev}^{tree}`], { cwd: root, encoding: "utf8" }).status === 0;

// Branch reflog subjects that git writes itself, untranslated: a fast-forward
// merge or pull, and the end of a rebase (or `pull --rebase`) with its `onto`.
// A commit entry always starts with `commit`, so a commit message never reads
// as either.
const FAST_FORWARD = /^(?:merge|pull)\b[^:]*: Fast-forward$/;
const REBASED_ONTO = /^(?:rebase|pull)\b.*(?:\(finish\)|finished): refs\/heads\/\S+ onto ([0-9a-f]{40})$/;

// The commits the item made on its branch, outside `fromBase`, read from the
// branch reflog (fix gate-followups, gate round 2). The graph alone cannot
// tell them from `development`'s once the branch fast-forwarded or rebased
// onto `development`; the reflog records how the branch got each value:
//   - a fast-forward made no commit: what it brought was made elsewhere —
//     if `development` holds it, it is `development`'s; if not, the base
//     rule compares it from the new base anyway;
//   - a rebase → its picks, the first-parent commits on top of its `onto`
//     (the commits it rewrote, or dropped as already upstream, are in the
//     reflog too, as the entries that made them);
//   - any other entry (commit, amend, cherry-pick, a real merge, a reset, an
//     unknown subject) → every first-parent, non-merge commit it brought over
//     the value before it; the oldest entry, its own value.
// Fails closed: an entry it cannot read counts as the item's.
// null when the reflog cannot show every commit of the window: no `heads`,
// HEAD off a branch, or a reflog without both photographs' heads (expired,
// logging off, a photograph taken off the branch). The caller then falls
// back to the first-parent walk.
function loggedOwnCommits(root, fromBase, heads) {
  if (!isSha(heads?.fromHead) || !isSha(heads?.toHead)) return null;
  try {
    const sym = spawnSync("git", ["symbolic-ref", "-q", "HEAD"], { cwd: root, encoding: "utf8" });
    const branch = sym.status === 0 ? sym.stdout.trim() : "";
    if (!branch) return null;
    // Newest first: entry i+1 is the value the branch had before entry i.
    const entries = git(root, ["log", "--walk-reflogs", "--no-show-signature", "-z", "--format=%H%x1f%gs", branch, "--"])
      .split("\u0000")
      .filter(Boolean)
      .map((e) => ({ sha: e.slice(0, e.indexOf("\u001f")), subject: e.slice(e.indexOf("\u001f") + 1) }));
    const values = new Set(entries.map((e) => e.sha));
    if (!values.has(heads.fromHead) || !values.has(heads.toHead)) return null;
    const list = (args, input) => git(root, args, {}, input).split("\n").filter(Boolean);
    const made = [];
    for (const [i, { sha, subject }] of entries.entries()) {
      if (FAST_FORWARD.test(subject)) continue;
      const low = REBASED_ONTO.exec(subject)?.[1] ?? entries[i + 1]?.sha;
      made.push(...(low ? list(["rev-list", "--first-parent", "--no-merges", `${low}..${sha}`]) : [sha]));
    }
    if (!made.length) return [];
    // A commit `fromBase` already holds is not "between the bases" (the
    // branch's creation point, a commit `development` absorbed before `from`).
    const unique = [...new Set(made)];
    const outside = new Set(list(["rev-list", "--stdin"], `^${fromBase}\n${unique.join("\n")}\n`));
    return unique.filter((sha) => outside.has(sha));
  } catch {
    return null;
  }
}

// The paths the item's own commits touched that `toBase` may hold (fix
// gate-followups, gate rounds 1 and 2). Of the item's own commits, the ones
// made on top of `toBase` (`--ancestry-path`) cannot be in it; any other one
// may have been absorbed by `development` — merged through a branch cut from
// the item, or cherry-picked by another item — and then Bt:p already holds
// the item's own change. Fails closed: such a path is the item's, whatever
// `development` did to it.
// The item's own commits are the union of two readings, each one used only
// when it can tell:
//   - the first-parent walk: the non-merge commits on HEAD's first-parent line
//     since `fromBase` (a commit that reached HEAD through a merge is
//     `development`'s) — unless that line runs through `development`'s own
//     first-parent line (a fast-forward onto `development`, or a rebase onto
//     it), where its commits are `development`'s;
//   - the branch reflog (loggedOwnCommits), anchored by the photographs'
//     heads — it tells the item's commits from `development`'s across a
//     fast-forward or a rebase.
// null when neither can tell: the caller then compares plainly.
function ownPathsBeforeBase(root, fromBase, toBase, heads) {
  const lines = (args) => git(root, args).split("\n").filter(Boolean);
  const devLine = new Set(lines(["rev-list", "--first-parent", `${fromBase}..refs/heads/${baseOf(root)}`]));
  const walked = lines(["rev-list", "--first-parent", `${fromBase}..HEAD`]).some((sha) => devLine.has(sha))
    ? null
    : lines(["rev-list", "--first-parent", "--no-merges", `${fromBase}..HEAD`]);
  const logged = loggedOwnCommits(root, fromBase, heads);
  if (!walked && !logged) return null;
  const onTop = new Set(lines(["rev-list", "--ancestry-path", `${toBase}..HEAD`]));
  const own = [...new Set([...(walked ?? []), ...(logged ?? [])])].filter((sha) => !onTop.has(sha));
  if (!own.length) return new Set();
  const names = git(root, ["diff-tree", "--stdin", "--root", "-r", "-z", "--no-renames", "--name-only", "--no-commit-id"], {}, `${own.join("\n")}\n`);
  return new Set(names.split("\u0000").filter(Boolean));
}

// The `from` side of a window under the base rule. With bases `fromBase` (of
// the `from` photograph) and `toBase` (of the `to` one) both set and
// different, every path the item had not changed at `from` (from:p = Bf:p)
// takes its content at `toBase`: what `development` brought between the bases
// is then on both sides and compares equal. Those paths, when `development`
// changed them (Bf:p ≠ Bt:p), are `viaMerge`. A path the item's own commits
// touched before the base moved (ownPathsBeforeBase) is the item's like a
// path it had changed at `from`: compared from `from` to `to`, never
// `viaMerge`. `heads` ({ fromHead, toHead }: the HEAD each photograph
// recorded) lets the branch reflog name the item's commits across a
// fast-forward or a rebase onto `development`. Any other window — equal
// bases, a base null, absent or unreadable, an item line neither the
// first-parent walk nor the reflog can read (no heads: an older state) — is
// returned as it is (`rebased` false): the plain comparison, as before the
// rule. A git failure while building the tree also falls back to the plain
// window (more is compared, never less).
export function windowFrom(root, from, fromBase, toBase, heads = null) {
  const plain = { from, viaMerge: [], rebased: false };
  if (!from || !isSha(fromBase) || !isSha(toBase) || fromBase === toBase) return plain;
  if (!resolvesToTree(root, fromBase) || !resolvesToTree(root, toBase)) return plain;
  let dir = null;
  try {
    const own = ownPathsBeforeBase(root, fromBase, toBase, heads);
    if (!own) return plain;
    const dev = treeChanges(root, fromBase, toBase);
    const mine = treeChanges(root, fromBase, from);
    const moved = [...dev]
      .filter(([path]) => !mine.has(path) && !own.has(path))
      .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0));
    if (!moved.length) return { from, viaMerge: [], rebased: true };
    // Removals first: a path that becomes a directory (or the reverse) is
    // freed before its new entry goes in.
    const gone = ([, e]) => /^0+$/.test(e.mode);
    const records = [
      ...moved.filter(gone).map(([path]) => `0 ${NO_BLOB}\t${path}`),
      ...moved.filter((m) => !gone(m)).map(([path, e]) => `${e.mode} ${e.sha}\t${path}`),
    ];
    dir = mkdtempSync(join(tmpdir(), "gate-base-"));
    const env = { GIT_INDEX_FILE: join(dir, "index") };
    git(root, ["read-tree", from], env);
    git(root, ["update-index", "--add", "--replace", "-z", "--index-info"], env, records.map((r) => `${r}\u0000`).join(""));
    const tree = git(root, ["write-tree"], env).trim();
    return { from: tree, viaMerge: moved.map(([path]) => path), rebased: true };
  } catch {
    return plain;
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}

const STATUS = { A: "added", D: "deleted", M: "modified", T: "modified" };

// Per file of one diff: removed lines (old numbering), added lines (new
// numbering) and the hunk header lines, from a zero-context patch.
// The `--- a/…` / `+++ b/…` header is skipped only before the first `@@` of
// each file: inside a hunk a line `+++x` is the added content `++x`, and
// `---i` the removed `--i` (feature mutate-only-what-changed, AC-13). Every
// `diff --git` starts a file over; `\ No newline at end of file` never counts.
function parsePatch(root, from, to, paths = []) {
  return patchFiles(git(root, patchArgs(from, to, paths)));
}

const patchArgs = (from, to, paths = []) => [
  "-c",
  "core.quotePath=false",
  "diff",
  "--no-renames",
  "--no-color",
  "--no-ext-diff",
  "-U0",
  from,
  ...(to ? [to] : []),
  "--",
  ...paths,
];

function patchFiles(patch) {
  const files = new Map();
  let cur = null;
  let inHunk = false;
  let oldLine = 0;
  let newLine = 0;
  for (const line of patch.split("\n")) {
    const head = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
    if (head) {
      cur = { removed: [], added: [], headers: [] };
      files.set(head[2], cur);
      inHunk = false;
      continue;
    }
    if (!cur) continue;
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      cur.headers.push(line);
      inHunk = true;
      continue;
    }
    // Before the first hunk: the file's header (index, mode, ---/+++ names).
    if (!inHunk) continue;
    if (line.startsWith("-")) cur.removed.push({ line: oldLine++, text: line.slice(1) });
    else if (line.startsWith("+")) cur.added.push({ line: newLine++, text: line.slice(1) });
  }
  return files;
}

// One `-U0` hunk header: `@@ -a[,b] +c[,d] @@[ context]` (no `,b` = 1). The
// text after the second `@@` (function context, a stray CR) is ignored.
const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@[\s\S]*$/;

// The hunks of one file, or null when any header is malformed or the hunks
// are out of order or overlap (each `a` must be ≥ the previous `a + max(b, 1)`).
function parseHunks(headers) {
  if (!Array.isArray(headers)) return null;
  const hunks = [];
  let floor = -Infinity;
  for (const h of headers) {
    const m = typeof h === "string" ? HUNK_HEADER.exec(h) : null;
    if (!m) return null;
    const a = Number(m[1]);
    const b = m[2] === undefined ? 1 : Number(m[2]);
    const d = m[4] === undefined ? 1 : Number(m[4]);
    if (a < floor) return null;
    floor = a + Math.max(b, 1);
    hunks.push({ a, b, d });
  }
  return hunks;
}

// feature mutate-only-what-changed, AC-3: where a line of the base tree sits in
// the current tree, by the `-U0` hunk headers of its file. Each hunk `-a,b +c,d`
// drops the lines a … a+b-1 (null: removed or rewritten) and shifts the lines
// ≥ a+b by d − b; an insertion (b = 0) after line a shifts the lines > a by d.
// No mapping can be trusted from a malformed header list: null for every line.
// A file with only a mode change has no hunk: its lines stay where they were.
export function mapOldLine(headers, line) {
  if (!Number.isInteger(line) || line < 1) return null;
  const hunks = parseHunks(headers);
  if (!hunks) return null;
  let shift = 0;
  for (const { a, b, d } of hunks) {
    if (b > 0) {
      if (line < a) break;
      if (line < a + b) return null;
      shift += d - b;
    } else {
      if (line <= a) break;
      shift += d;
    }
  }
  return line + shift;
}

// The inverse of mapOldLine: the base-tree line whose image is `line` of the
// current tree, or null for a line the hunks added (or any line, when the
// headers are malformed). It walks the current tree's lines region by region —
// kept lines, then the lines each hunk added — so the base side of a range is
// never expanded line by line.
export function mapNewLine(headers, line) {
  if (!Number.isInteger(line) || line < 1) return null;
  const hunks = parseHunks(headers);
  if (!hunks) return null;
  let shift = 0;
  for (const { a, b, d } of hunks) {
    // Last kept line before the hunk, then the last line the hunk added.
    const kept = (b > 0 ? a - 1 : a) + shift;
    if (line <= kept) break;
    if (line <= kept + d) return null;
    shift += d - b;
  }
  const old = line - shift;
  return old >= 1 ? old : null;
}

// Collapse consecutive line numbers into [start, end] ranges.
function toRanges(numbers) {
  const ranges = [];
  for (const n of numbers) {
    const last = ranges[ranges.length - 1];
    if (last && n === last[1] + 1) last[1] = n;
    else ranges.push([n, n]);
  }
  return ranges;
}

// The fix diff: every file that changed between two photographs, with the
// ranges of lines that are new or changed on the `to` side. With `headers`,
// each file also carries its `-U0` hunk headers (mapOldLine's input; none for
// a mode-only or binary change).
export function diffLines(root, from, to, { headers = false } = {}) {
  const names = git(root, ["-c", "core.quotePath=false", "diff", "--no-renames", "--name-status", from, to]);
  const patch = parsePatch(root, from, to);
  const files = [];
  for (const row of names.split("\n")) {
    if (!row.trim()) continue;
    const [code, path] = row.split("\t");
    const status = STATUS[code[0]] || "modified";
    // A deleted file has no added lines, so its ranges come out empty.
    const added = (patch.get(path)?.added || []).map((a) => a.line);
    const file = { path, class: classifyPath(root, path), status, ranges: toRanges(added) };
    if (headers) file.headers = [...(patch.get(path)?.headers ?? [])];
    files.push(file);
  }
  return files;
}

// Fix gate-runs-go-submodule (AC-10, R-4): the changed lines inside a fork
// checkout `dir` (absolute) against `baseSha`: committed, uncommitted and
// untracked (outside its .gitignore), as diffLines-shaped entries whose paths
// carry `prefix` (the module dir in the parent). Every git call goes through
// `run`, the fork's disarmed runner (risk-paths.mjs › forkGit, R-4):
// (args) → { status, stdout }. A deleted file has empty ranges; a rename is a
// delete plus an add (--no-renames).
export function subDiffLines(root, dir, prefix, baseSha, run) {
  const out = new Map();
  const put = (path, status, ranges) =>
    out.set(path, { path: `${prefix}/${path}`, class: classifyPath(root, `${prefix}/${path}`), status, ranges });
  const tryGit = (args) => {
    const r = run(args);
    return r.status === 0 ? String(r.stdout ?? "") : "";
  };
  if (baseSha) {
    const names = tryGit(["-c", "core.quotePath=false", "diff", "--no-renames", "--name-status", baseSha]);
    // Unreadable: names alone.
    const patch = patchFiles(tryGit(patchArgs(baseSha)));
    for (const row of names.split("\n")) {
      if (!row.trim()) continue;
      const [code, path] = row.split("\t");
      put(path, STATUS[code[0]] || "modified", toRanges((patch.get(path)?.added || []).map((a) => a.line)));
    }
  }
  for (const path of tryGit(["ls-files", "-z", "--others", "--exclude-standard"]).split("\0").filter(Boolean)) {
    let lines = 0;
    try {
      const text = readFileSync(join(dir, path), "utf8");
      lines = text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
    } catch {
      /* unreadable: no lines */
    }
    put(path, "added", lines ? [[1, lines]] : []);
  }
  return [...out.values()];
}

// A hunk header without git's "function context" (the text after the second
// `@@`): with a wide window it names a line just outside it.
export const bareHunkHeaders = (patch) => String(patch).replace(/^(@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@).*$/gm, "$1");

// The text of the diff between two tree-ishes with `context` lines around each
// change ("" when nothing changed); the pipeline state stays out. A `context`
// that is not an integer >= 0 throws before git runs; a git failure throws.
export function diffHunks(root, from, to, { context = 20 } = {}) {
  if (!Number.isInteger(context) || context < 0) throw new TypeError(`diffHunks: context must be an integer >= 0, got ${String(context)}`);
  const patch = git(root, [
    "-c",
    "core.quotePath=false",
    "diff",
    "--no-renames",
    "--no-color",
    "--no-ext-diff",
    `-U${context}`,
    from,
    to,
    "--",
    ".",
    ":(exclude).claude/state",
  ]);
  return bareHunkHeaders(patch);
}

function fileAt(root, snap, path) {
  try {
    return git(root, ["cat-file", "-p", `${snap}:${path}`]);
  } catch {
    return "";
  }
}

const norm = (s) => s.trim().replace(/\s+/g, " ");
const ASSERT = /\bexpect(TypeOf)?\s*\(|\bassert(\.\w+)*\s*\(/;
const TEST_DECL = /^(it|test)(\.each)?\s*[(`]/;
// The methods that switch a test or suite off (or focus another): ONE list,
// for `it`/`test`/`describe` and for the aliases of the db-spec idiom alike.
const SKIP_METHODS = "skip|only|todo|skipIf|runIf";
const SKIP = new RegExp(
  `\\b(it|test|describe)\\.(${SKIP_METHODS})\\b|(^|[^\\w.])(xit|xtest|xdescribe|fit|fdescribe)\\s*\\(|\\b(skip|todo|only)\\s*:\\s*true\\b`,
);
// Fix gate-followups (Defeito 3): the conditional idiom of the db-specs, as a
// whole line of code (comments and strings blanked, whitespace collapsed):
// `const <name> = dbTestsEnabled() ? describe : describe.skip`, `;` optional.
// Only in a `*.db-spec.ts` is it not a skip; anywhere else, and every other
// variation, is still `skip-added`. Its `<name>` is an alias of `describe`.
const DB_IDIOM = /^const ([A-Za-z_$][\w$]*) = dbTestsEnabled\(\) \? describe : describe\.skip ?;?$/;
const DB_SPEC = /\.db-spec\.ts$/;
const idiomName = (code) => DB_IDIOM.exec(code)?.[1] ?? null;
// An alias stands for `describe`, so it is read like `describe` in SKIP: any
// SKIP_METHODS member, called or not (`suite.skipIf(true)(…)`, `suite.runIf(c)(…)`,
// `const off = suite.skip`), on a line of code — not `x.alias.skip`.
const aliasPattern = (names) =>
  names.length
    ? new RegExp(`(^|[^\\w$.])(${names.map((n) => n.replace(/\$/g, "\\$")).join("|")})\\s*\\.\\s*(${SKIP_METHODS})\\b`)
    : null;
// Files that decide WHICH tests run: editing them can drop a test without
// touching it. package.json only counts through `jest` and `test*` scripts.
const TEST_CONFIG_FILE = /(^|\/)(jest|vite|vitest|stryker)[\w.-]*\.config\.[cm]?[jt]s$/;
const PACKAGE_JSON = /(^|\/)package\.json$/;

// `/` opens a regex literal (not a division) after these tokens.
const REGEX_AFTER_PUNCT = /[(,=:[!&|?{};+\-*%<>~^]$/;
const REGEX_AFTER_WORD = /\b(return|typeof|case|in|of|new|delete|void|throw|else|do|yield|await)$/;

// The code of a whole file, one entry per line, with string and regex
// contents, template-literal text and comments blanked — so test DATA and
// comments that mention `it.skip(` or `expect(`, and brackets inside a regex,
// are never taken for test code. It is one pass over the FILE, not per line:
// template literals and block comments span lines (fix gate-deferred, cause 2).
// Template `${...}` interpolations stay code.
function lex(text) {
  let out = "";
  let state = "code"; // code | line | block | ' | " | tpl | regex | class
  const braces = []; // open-brace count of each `${` we are inside
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const d = text[i + 1];
    if (state === "code") {
      if (c === "/" && d === "/") {
        state = "line";
        i++;
      } else if (c === "/" && d === "*") {
        state = "block";
        i++;
      } else if (c === "'" || c === '"') {
        state = c;
        out += '""';
      } else if (c === "`") {
        state = "tpl";
        out += "`";
      } else if (c === "/" && regexAllowed(out, d)) {
        state = "regex";
        out += "R";
      } else if (c === "}" && braces.length && braces[braces.length - 1] === 0) {
        braces.pop();
        state = "tpl";
        out += "}";
      } else {
        if (braces.length && c === "{") braces[braces.length - 1]++;
        if (braces.length && c === "}") braces[braces.length - 1]--;
        out += c;
      }
    } else if (state === "line") {
      if (c === "\n") {
        state = "code";
        out += "\n";
      }
    } else if (state === "block") {
      if (c === "*" && d === "/") {
        state = "code";
        i++;
      } else if (c === "\n") out += "\n";
    } else if (state === "'" || state === '"') {
      if (c === "\\") {
        if (d === "\n") out += "\n";
        i++;
      } else if (c === state) state = "code";
      else if (c === "\n") {
        state = "code"; // an unterminated string ends at the line
        out += "\n";
      }
    } else if (state === "tpl") {
      if (c === "\\") {
        if (d === "\n") out += "\n";
        i++;
      } else if (c === "`") {
        state = "code";
        out += "`";
      } else if (c === "$" && d === "{") {
        braces.push(0);
        state = "code";
        out += "${";
        i++;
      } else if (c === "\n") out += "\n";
    } else {
      // regex literal, or a [character class] inside one
      if (c === "\\") {
        if (d === "\n") out += "\n";
        i++;
      } else if (state === "regex" && c === "[") state = "class";
      else if (state === "class" && c === "]") state = "regex";
      else if (state === "regex" && c === "/") state = "code";
      else if (c === "\n") {
        state = "code";
        out += "\n";
      }
    }
  }
  return { lines: out.split("\n"), state, open: braces.length };
}

// Every reading of a file, each one code string per line. A file that ends
// normally has one reading: the whole-file lex. A file that ends inside a
// template, a block comment or a `${` — one stray backtick or `/*` in JSX
// text or a broken fixture — would blank every later line under that lex and
// hide deleted assertions (fail open, fix gate-minors M7), and which opener is
// the stray one cannot be known. So it gets two readings — the line read on
// its own first, then the whole-file reading — kept APART: a token counts if
// any reading shows it, and assertion spans are computed per reading and
// united, so no bracket count ever mixes both. Joining the two into one string
// per line let template text close a span early (fix gate-m7).
export function codeReadings(text) {
  const whole = lex(text);
  if (whole.state !== "tpl" && whole.state !== "block" && !whole.open) return [whole.lines];
  return [text.split("\n").map((line) => lex(line).lines[0]), whole.lines];
}


// `/>` closes a self-closing JSX tag when it follows a tag name, an attribute,
// a `{...}` value or a (blanked) string: <br/>, <Badge n={3} />, <a b="" />.
const JSX_BEFORE_SELF_CLOSE = /[\w$}"]$/;

// Inside a JSX tag that is still open (`<Collapse in`, `<div data-in`), `/>`
// self-closes even after a keyword-named boolean attribute; the keyword
// exemption is for `return />/` and friends in plain code (fix gate-minors, M1).
// Scans back over the code, not a short tail: a `>` inside `{...}` (an arrow
// or a comparison in an attribute value) does not close the tag, and `a<b` is
// a comparison, not a tag (gate-minors, gate round 1).
function insideOpenTag(out) {
  let depth = 0;
  for (let i = out.length - 1, stop = Math.max(0, out.length - 2000); i >= stop; i--) {
    const c = out[i];
    if (c === "}") depth++;
    else if (c === "{") {
      if (depth === 0) return false;
      depth--;
    } else if (depth > 0) continue;
    else if (c === ">") return false;
    else if (c === "<") return /[A-Za-z]/.test(out[i + 1] ?? "") && !/[\w$]/.test(out[i - 1] ?? "");
  }
  return false;
}

function regexAllowed(out, next) {
  const tail = out.slice(-64).replace(/\s+$/, "");
  if (tail.endsWith("<")) return false; // a JSX closing tag: </b>
  // Anywhere else `/>` opens a regex that starts with `>`: split(/>/), return />/.
  // A blanket `/>` = JSX rule made the closing `/` open a fake regex that
  // swallowed the rest of the line (fix gate-deferred, gate round 2).
  if (next === ">" && JSX_BEFORE_SELF_CLOSE.test(tail) && (insideOpenTag(out) || !REGEX_AFTER_WORD.test(tail))) return false;
  return tail === "" || REGEX_AFTER_PUNCT.test(tail) || REGEX_AFTER_WORD.test(tail);
}

// Net bracket depth of one line of code.
function depthDelta(code) {
  let d = 0;
  for (const c of code) {
    if ("([{".includes(c)) d++;
    else if (")]}".includes(c)) d--;
  }
  return d;
}

// Line numbers (1-based) that belong to an assertion STATEMENT. Prettier wraps
// `expect(...)` over several lines, and the line a fix loosens — `).toEqual(`,
// a property inside `toEqual({`, a chained `.toHaveBeenCalledWith(` — often
// carries no `expect(` of its own. Works on ONE reading from codeReadings().
function assertionLines(code) {
  const span = new Set();
  let active = false;
  let depth = 0;
  code.forEach((raw, i) => {
    const t = raw.trim();
    if (active && (depth > 0 || /^[.)\]]/.test(t))) {
      span.add(i + 1);
      depth = Math.max(0, depth + depthDelta(t));
      return;
    }
    active = ASSERT.test(t);
    depth = 0;
    if (active) {
      span.add(i + 1);
      depth = Math.max(0, depthDelta(t));
    }
  });
  return span;
}

// Spans of the assertion statements of a broken file, each read from a lex
// that STARTS at the statement's own line (fix gate-m7, gate round 1). A
// statement starts in code, so this reading is right wherever the stray opener
// sits: above the statement it inverts the whole-file reading, and a multi-line
// template inside the statement breaks the line-alone reading — with the
// stray above such a template, both of those end the span early.
function anchoredSpans(text, readings) {
  const lines = text.split("\n");
  const span = new Set();
  for (let i = 0; i < lines.length; i++) {
    if (!readings.some((reading) => ASSERT.test(reading[i] ?? ""))) continue;
    const own = assertionLines(lex(lines.slice(i).join("\n")).lines);
    for (let k = 1; own.has(k); k++) span.add(i + k);
  }
  return span;
}

// A line removed here and re-added elsewhere in the same file (same text after
// whitespace normalisation) moved; it did not weaken anything.
function multiset(lines) {
  const m = new Map();
  for (const l of lines) m.set(norm(l.text), (m.get(norm(l.text)) || 0) + 1);
  return m;
}
function take(m, text) {
  const k = norm(text);
  const n = m.get(k) || 0;
  if (n === 0) return false;
  m.set(k, n - 1);
  return true;
}

// What in a package.json decides which tests run: the `jest` object and every
// `test*` script. Compared as data, not by line (fix gate-deferred, cause 3).
function testConfig(text) {
  const j = JSON.parse(text || "{}");
  const scripts = Object.entries(j.scripts || {}).filter(([k]) => /^test/.test(k));
  return JSON.stringify([j.jest ?? null, scripts]);
}
function testConfigChanged(root, from, to, f) {
  const before = f.status === "added" ? "" : fileAt(root, from, f.path);
  const after = f.status === "deleted" ? "" : fileAt(root, to, f.path);
  try {
    return testConfig(before) !== testConfig(after);
  } catch {
    return true; // unparsable and changed: fail closed
  }
}

// Tests the fixes weakened: assertions removed or changed (wrapped ones too),
// test cases removed, skip/only/todo/skipIf/runIf added, test files deleted,
// and test-selection config changed.
export function weakenedHits(root, from, to) {
  const files = diffLines(root, from, to);
  const tests = files.filter((f) => f.class === "test");
  const configs = files.filter(
    (f) => f.class !== "test" && (TEST_CONFIG_FILE.test(f.path) || PACKAGE_JSON.test(f.path))
  );
  const hits = [];
  const patch = parsePatch(
    root,
    from,
    to,
    [...tests, ...configs].filter((f) => f.status !== "deleted").map((f) => f.path)
  );
  for (const f of tests) {
    if (f.status === "deleted") {
      hits.push({ path: f.path, kind: "file-deleted", line: null, text: "" });
      continue;
    }
    const p = patch.get(f.path);
    if (!p) continue;
    const oldReadings = f.status === "added" ? [[]] : codeReadings(fileAt(root, from, f.path));
    const newReadings = codeReadings(fileAt(root, to, f.path));
    // A line is in an assertion span if ANY reading puts it there; each span is
    // counted within one reading only (fix gate-m7). In a broken file each
    // assertion is also spanned from a lex that starts at its own line
    // (anchoredSpans — gate-m7, gate round 1).
    const span = new Set(oldReadings.flatMap((reading) => [...assertionLines(reading)]));
    if (oldReadings.length > 1) for (const n of anchoredSpans(fileAt(root, from, f.path), oldReadings)) span.add(n);
    const readded = multiset(p.added);
    const reremoved = multiset(p.removed);
    for (const r of p.removed) {
      if (take(readded, r.text)) continue;
      const t = norm(r.text);
      const codes = oldReadings.map((reading) => norm(reading[r.line - 1] ?? ""));
      if (codes.some((code) => TEST_DECL.test(code)))
        hits.push({ path: f.path, kind: "test-removed", line: r.line, text: t });
      if (codes.some((code) => ASSERT.test(code)) || span.has(r.line))
        hits.push({ path: f.path, kind: "assertion-removed", line: r.line, text: t });
    }
    // AC-6..AC-8 (gate-followups): the idiom line of a db-spec is no skip; the
    // aliases are the names of every idiom line of the whole file at `to`.
    const dbSpec = DB_SPEC.test(f.path);
    const alias = aliasPattern([...new Set(newReadings.flatMap((reading) => reading.map((l) => idiomName(norm(l))).filter(Boolean)))]);
    for (const a of p.added) {
      if (take(reremoved, a.text)) continue;
      const codes = newReadings.map((reading) => norm(reading[a.line - 1] ?? ""));
      if (codes.some((code) => (SKIP.test(code) && !(dbSpec && DB_IDIOM.test(code))) || alias?.test(code)))
        hits.push({ path: f.path, kind: "skip-added", line: a.line, text: norm(a.text) });
    }
  }
  for (const f of configs) {
    const p = patch.get(f.path) || { removed: [], added: [] };
    const first = [...p.removed, ...p.added][0] || { line: null, text: "" };
    const changed = PACKAGE_JSON.test(f.path) ? testConfigChanged(root, from, to, f) : true;
    if (changed)
      hits.push({ path: f.path, kind: "config-changed", line: first.line, text: norm(first.text) });
  }
  return hits;
}

// Backticked tokens listed under one `## <heading>` of a markdown doc, up to
// the next `## ` heading, each mapped to EVERY doc line that lists it (the
// justification the FACTS must show). Tokens anywhere else do not count.
export function sectionTokens(doc, heading) {
  const tokens = new Map();
  let inside = false;
  for (const line of doc.split("\n")) {
    if (/^## /.test(line)) {
      inside = line.trim() === `## ${heading}`;
      continue;
    }
    if (!inside) continue;
    for (const m of line.matchAll(/`([^`]+)`/g)) {
      const token = m[1].trim();
      const lines = tokens.get(token) || [];
      if (!lines.includes(line.trim())) lines.push(line.trim());
      tokens.set(token, lines);
    }
  }
  return tokens;
}

// A justification is new this round when ANY line listing the token was not in
// the doc at the previous photograph: an old approval never covers a line
// added since (fix gate-deferred, gate round 1).
export function isNewJustification(lines, before = []) {
  return lines.some((l) => !before.includes(l));
}

export const WEAKENED_SECTION = L("heading.testsChanged");

// pipeline-examples-autonomy AC-29: file → reason of the request behind its
// latest recorded unlock. Only the history counts: a request nobody used to
// edit the file is not in it.
export function unlockReasons(root) {
  const file = join(stateDir(root), "unlock-history.jsonl");
  const reasons = new Map();
  if (!existsSync(file)) return reasons;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (typeof e?.file === "string" && e.file) reasons.set(e.file, e.reason ?? "");
    } catch {
      /* a broken line unlocks nothing */
    }
  }
  return reasons;
}

// file → blob sha of the version the test-owner last wrote (unlock-record.mjs).
// A version adopted from the history is nobody's recorded write.
export function ownerBlobs(root) {
  const blobs = new Map();
  for (const [file, v] of protectedVersions(root)) {
    if (v.via === "test-owner") blobs.set(file, v.sha);
    else if (v.via === "append" && typeof v.owner === "string" && /^[0-9a-f]{40}$/.test(v.owner)) blobs.set(file, v.sha);
  }
  return blobs;
}

// Blob sha of `path` in tree `tree`; null when the tree does not hold it.
function blobAt(root, tree, path) {
  const r = spawnSync("git", ["rev-parse", "-q", "--verify", `${tree}:${path}`], { cwd: root, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

export function readItemDoc(root, state) {
  const rel = state?.artifacts?.doc;
  if (!rel) return "";
  const file = join(root, rel);
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}

// The item doc as it was in a photograph — what `newThisRound` compares to.
export function docAt(root, state, snap) {
  const rel = state?.artifacts?.doc;
  return rel && snap ? fileAt(root, snap, rel) : "";
}

// The photographs round N compares: N-1 → N. Round 1 (feature
// pipeline-pl-1-33, PL-20) compares against the snapshot `wf` took when the
// item entered `implementation`: a test weakened while implementing is caught
// in the first round, not after a whole judged round. Items without that
// snapshot (started before it existed) keep the old "no pair" round 1.
export function roundPair(state) {
  const gate = state?.gate || { round: 0, snapshots: [] };
  const round = gate.round || 0;
  if (round === 1 && state?.testLock?.snapshot && gate.snapshots[0])
    return { round, from: state.testLock.snapshot, to: gate.snapshots[0] };
  if (round < 2) return { round, from: null, to: null };
  return { round, from: gate.snapshots[round - 2], to: gate.snapshots[round - 1] };
}

const NO_FIX_DIFF = "round 1 (or no round yet): there is no fix diff — the whole change is under review";

async function main(argv) {
  const root = findRoot(process.cwd());
  const state = readState(root);
  if (!state) {
    process.stderr.write("gate-diff: no active item\n");
    return exitAfterFlush(1);
  }
  const { round, from, to } = roundPair(state);
  const out = (obj) => process.stdout.write(JSON.stringify(obj, null, 2) + "\n");
  // The `from` side the comparisons read (the base rule); `from` itself stays
  // the photograph — the item doc of that moment is read from it.
  const windowOf = () => {
    const { fromBase, toBase, fromHead, toHead } = roundBases(state);
    return windowFrom(root, from, fromBase, toBase, { fromHead, toHead });
  };

  // `hunks` shows nothing before round 2, drift or not (as `lines` shows no fix diff).
  if (argv[0] === "hunks" && (!from || round < 2)) return;
  if (to && (argv[0] === "lines" || argv[0] === "weakened" || argv[0] === "hunks")) {
    const drift = driftSince(root, to);
    if (drift.length) {
      process.stderr.write(
        `gate-diff: the tree changed after round start (outside docs/): ${drift.join(", ")} — ` +
          "the round's photograph no longer shows what is reviewed\n"
      );
      return exitAfterFlush(2);
    }
  }

  switch (argv[0]) {
    case "lines": {
      // The fix diff exists only from round 2; round 1's pair is for `weakened`.
      if (!from || round < 2) return out({ round, from: null, to, files: [], note: NO_FIX_DIFF });
      return out({ round, from, to, files: diffLines(root, windowOf().from, to) });
    }
    case "hunks": {
      try {
        process.stdout.write(diffHunks(root, windowOf().from, to));
      } catch {
        process.stderr.write("gate-diff: hunks failed\n");
        return exitAfterFlush(1);
      }
      return;
    }
    case "weakened": {
      if (!from) return out({ round, hits: [], justified: [], unjustified: [], note: NO_FIX_DIFF });
      const win = windowOf();
      const hits = weakenedHits(root, win.from, to);
      const listed = sectionTokens(readItemDoc(root, state), WEAKENED_SECTION);
      const listedFrom = sectionTokens(docAt(root, state, from), WEAKENED_SECTION);
      // The test owner changed an unlocked file on purpose: the unlock is the
      // justification, ahead of any doc line.
      const history = unlockReasons(root);
      // AC-29.b/c: in the new flow the history alone proves nothing — a
      // command may have changed the file after the owner did. The unlock
      // justifies only the version the test-owner wrote; any other content of
      // a file of the history is unjustified, whatever the doc lists.
      const owned = isLegacy(state) ? null : ownerBlobs(root);
      const unlocked = new Map([...history].filter(([path]) => !owned || (owned.has(path) && owned.get(path) === blobAt(root, to, path))));
      const tampered = (path) => history.has(path) && !unlocked.has(path);
      // Fix a1-a2-follow-ups (AC-3): the deletion of a locked test the
      // approved spec retires — the decision `restoreLocked` leaves it
      // deleted by (removedBySpec), for a file absent from the photograph the
      // drift check holds equal to the disk — is justified by the spec
      // itself. Only the deletion: any other weakening of that file is judged
      // as before.
      const retired = removedBySpec(root, state);
      const bySpec = (h) => h.kind === "file-deleted" && retired.has(h.path);
      // retire-lane AC-19: in a retire the approved plan justifies the removal of its candidates —
      // the test, its assertions, the body of a merged one — and nothing else (never a skip).
      let byPlan = () => null;
      if (state.type === "retire") {
        const { retireJustifier } = await import("./retire.mjs");
        const justifier = retireJustifier(root, state);
        const olds = new Map();
        const news = new Map();
        // The new end of the window, read like the old side; null when the file is absent there.
        const newAt = (path) => {
          try {
            return git(root, ["cat-file", "-p", `${to}:${path}`]);
          } catch {
            return null;
          }
        };
        byPlan = (h) => {
          if (!olds.has(h.path)) olds.set(h.path, fileAt(root, win.from, h.path));
          if (!news.has(h.path)) news.set(h.path, newAt(h.path));
          return justifier(h, olds.get(h.path), news.get(h.path));
        };
      }
      const planned = new Map(hits.map((h) => [h, byPlan(h)]));
      const justified = hits
        .filter((h) => planned.get(h) || bySpec(h) || unlocked.has(h.path) || (listed.has(h.path) && !tampered(h.path)))
        .map((h) =>
          planned.get(h)
            ? { ...h, justification: planned.get(h), newThisRound: false }
            : bySpec(h)
            ? { ...h, justification: `removed by the spec: ${retired.get(h.path)}`, newThisRound: false }
            : unlocked.has(h.path)
              ? { ...h, justification: `unlocked: ${unlocked.get(h.path)}`, newThisRound: false }
              : {
                  ...h,
                  justification: listed.get(h.path).join(" | "),
                  newThisRound: isNewJustification(listed.get(h.path), listedFrom.get(h.path)),
                }
        );
      const unjustified = hits.filter(
        (h) => !planned.get(h) && !bySpec(h) && !unlocked.has(h.path) && (!listed.has(h.path) || tampered(h.path))
      );
      // viaMerge: the paths compared from the new base because only
      // `development` changed them (present only when the base moved).
      out({ round, from, to, hits, justified, unjustified, ...(win.rebased ? { viaMerge: win.viaMerge } : {}) });
      return exitAfterFlush(unjustified.length ? 1 : 0);
    }
    default:
      process.stderr.write("usage: gate-diff.mjs <lines|weakened|hunks>\n");
      return exitAfterFlush(1);
  }
}

import { runAsMain } from './run-as-main.mjs';
const mainArgv1 = process.argv[1];
const mainUrl = import.meta.url;
if (runAsMain(mainArgv1, mainUrl)) {
  main(process.argv.slice(2));
}
