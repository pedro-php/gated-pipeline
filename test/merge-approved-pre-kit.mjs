// Shared fixtures of the merge-approved-checks-first pre-merge tests. Holds no test of its own
// (`node --test` only runs *.test.mjs). A fixture is a throwaway repo (makeRepo) whose registry
// is a stub `packages.mjs` with the apps `a` (typecheck) and `b` (build), `development` checked
// out, the branch `fix/b` carrying the work, and an approval recorded for it.
import { mkdtempSync, readdirSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as M from './merge-approved.mjs';
import { makeRepo, git, write, commitAll } from './test-kit.mjs';

export const SLUG = 'merge-approved-checks-first';
export const BR = 'fix/b';
export const PREFIX = M.MERGE_TREE_PREFIX ?? 'gated-merge-check-';
export const OVERRIDE = 'approved in the question despite DO NOT MERGE';
export const need = (n) =>
  M[n] ??
  (() => {
    throw new Error(`NotImplemented: ${n}`);
  });

export const CMD_A = 'npm --prefix a run typecheck';
export const CMD_B = 'npm --prefix b run build';
export const entry = (id, extra = {}) => ({
  id,
  dir: id,
  kind: 'app',
  consumers: [],
  prepareMerge: [],
  postMerge: [id === 'a' ? CMD_A : CMD_B],
  ...extra,
});

const BASE = {
  'a/src/x.ts': 'export const x = 1;\nexport const y = 2;\n',
  'a/src/type.service.ts': 'export type T = string;\n',
  'b/src/y.ts': 'export const y = 1;\n',
  'b/src/z.ts': 'export const z = 1;\n',
  'docs/note.md': 'note\n',
};

const temps = [];
export const cleanupKit = () => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
};
export const tempDir = (p = 'pre-') => {
  const d = mkdtempSync(join(tmpdir(), p));
  temps.push(d);
  return d;
};

export const head = (root, ref = 'development') => git(root, ['rev-parse', `refs/heads/${ref}`]);
export const parents = (root, rev) => git(root, ['rev-list', '--parents', '-n', '1', rev]).split(' ').slice(1);
export const treeOf = (root, rev) => git(root, ['rev-parse', `${rev}^{tree}`]);
export const status = (root) => git(root, ['status', '--porcelain']);
export const writeFiles = (root, files) => Object.entries(files).forEach(([rel, c]) => write(root, rel, c));

export const approvalFile = (root) => join(root, '.claude/state/approvals/fix__b.json');
export function writeApproval(root, { sha, decision = 'MERGE', override = null, checksOverride } = {}) {
  const a = { branch: BR, sha, override, decision, at: new Date().toISOString() };
  if (checksOverride) a.checksOverride = checksOverride;
  write(root, '.claude/state/approvals/fix__b.json', JSON.stringify(a));
}

// branchFiles / devFiles: { rel: content } committed on the branch / on development after the fork.
// contained: development merges the branch (fast-forward) before the run.
// checksOverride: an object, or fn(fx) → object (fx has the development sha as `devBefore`).
export function preFixture({ branchFiles = {}, devFiles = {}, contained = false, decision = 'MERGE', override = null, registry, checksOverride } = {}) {
  const entries = registry ?? [entry('a'), entry('b')];
  const root = makeRepo(BASE, { branch: null });
  temps.push(root);
  write(root, '.claude/hooks/packages.mjs', `export const loadPackages = () => (${JSON.stringify({ entries, problems: [] })});\n`);
  commitAll(root, 'registry');
  git(root, ['checkout', '-qb', BR]);
  writeFiles(root, branchFiles);
  commitAll(root, 'branch work');
  const sha = head(root, BR);
  git(root, ['checkout', '-q', 'development']);
  if (contained) git(root, ['merge', '-q', '--ff-only', BR]);
  writeFiles(root, devFiles);
  if (Object.keys(devFiles).length) commitAll(root, 'development work');
  const fx = { root, sha, tmp: tempDir('pre-tmp-'), decision, override, devBefore: head(root) };
  writeApproval(root, { sha, decision, override, checksOverride: typeof checksOverride === 'function' ? checksOverride(fx) : checksOverride });
  return fx;
}

// Advances development by one real commit (another merge entering).
export function moveDevelopment(root, files = { 'b/src/other.ts': 'export const other = 1;\n' }) {
  writeFiles(root, files);
  commitAll(root, 'another merge');
  return head(root);
}

// A runCheck that records every call and answers with statusOf(cmd); `hook(cmd, o, n)` runs first.
export function recorder(statusOf = () => 0, hook) {
  const calls = [];
  const runCheck = (cmd, o = {}) => {
    let tree = null;
    try {
      tree = treeOf(o.cwd, 'HEAD');
    } catch {}
    calls.push({ cmd, cwd: o.cwd, phase: o.phase, tree });
    hook?.(cmd, o, calls.length);
    const s = statusOf(cmd);
    return { status: s, tail: s ? 'boom' : '' };
  };
  return { calls, runCheck };
}

// Runs mergeApproved with a counting prepareTree; an escaping exception is returned as `threw`.
export function runMerge(fx, { runCheck, decision } = {}) {
  const prepared = [];
  const prepareTree = (root, commit) => {
    const t = need('prepareMergeTree')(root, commit);
    prepared.push(t.dir);
    return t;
  };
  try {
    const r = need('mergeApproved')({ root: fx.root, branch: BR, decision: decision ?? fx.decision, runCheck, prepareTree, tmp: fx.tmp });
    return { r, threw: null, prepared };
  } catch (e) {
    return { r: null, threw: e, prepared };
  }
}

export const leftovers = (tmp) => readdirSync(tmp).filter((n) => n.startsWith(PREFIX));
export const exitOf = (r) => (r ? need('mergeExitCode')(r) : 1);
export const readApprovalText = (root) => (existsSync(approvalFile(root)) ? readFileSync(approvalFile(root), 'utf8') : null);
export const refusalRecorded = (root, sha) => {
  const p = need('checksRefusalPath')(root, BR);
  return existsSync(p) || need('readChecksRefusal')(root, BR, sha) !== null;
};
