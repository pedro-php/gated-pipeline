// Fix branch-first-guard-hardening — a rebase in progress detaches HEAD, so
// the branch on disk no longer says where `git rebase --continue` (or any
// committing verb) ends: the guard reads `head-name` from `rebase-merge` and
// `rebase-apply` in the git dir of the TARGET tree. And the mainline denial
// of `guardItemCommit` names the way out: a new item via
// `wf.mjs mainline-question`.
//   AC-3  rebase in progress: which `head-name` counts as the mainline
//   AC-5  the text of the mainline denial (and of pull/push/reset, unchanged)
//   AC-6  during a rebase started on development: what is denied, what passes
// Runners over the approved rows (spec-rows/branch-first-guard-hardening.json).
// Stopped rebases, `git am` and bisect are built with real git.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/branch-first-guard-hardening-rebase.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { makeRepo, git, write, hook } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const tmp = (prefix) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  temps.push(d);
  return d;
};

const SESSION = 's1';
const MAIN_TREE = '<árvore principal>';
const DETACHED = 'HEAD destacado';

const spans = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);

// ---- trees ----------------------------------------------------------------

// The main checkout: development holds the base commit (with a `src`
// subfolder), the tree sits on feature-a, created from development.
function mainTree() {
  const root = makeRepo({ 'a.txt': 'a\n', 'src/b.txt': 'b\n' }, { branch: 'feature-a' });
  temps.push(root);
  return root;
}

// A linked worktree of `root`: on an existing branch (`on`) or on a branch it
// creates from HEAD (`create`).
function linkedWorktree(root, { on, create }) {
  const path = join(tmp('wt-linked-'), 'tree');
  git(root, create ? ['worktree', 'add', '-q', '-b', create, path] : ['worktree', 'add', '-q', path, on]);
  return path;
}

// ---- item state -------------------------------------------------------------

function itemState({ startBranch, waivedOn = null }) {
  return {
    item: 'meu-item',
    slug: 'meu-item',
    type: 'fix',
    flow: 2,
    stage: 'tests',
    session: SESSION,
    touched: new Date().toISOString(),
    created: new Date().toISOString().slice(0, 10),
    artifacts: { doc: 'docs/fixes/x-meu-item.md', tests: [] },
    startBranch,
    ...(waivedOn ? { mainlineWaived: { branch: waivedOn, at: new Date().toISOString() } } : {}),
  };
}
const putState = (root, s) => write(root, '.claude/state/current.json', JSON.stringify(s, null, 2) + '\n');

// "nenhum" → null; "padrão[, com `mainlineWaived` X][, na árvore principal |
// na worktree ligada]" → the default item (in `tests`, `startBranch`
// worktree-x); "o da árvore de item" → started on feature-a; "sim, na worktree
// ligada, `startBranch` B" → started on B. `where`: which tree holds it.
function itemOf(cell) {
  const c = String(cell);
  if (/^nenhum/.test(c)) return null;
  let startBranch;
  if (/^padrão/.test(c)) startBranch = 'worktree-x';
  else if (/^o da árvore de item$/.test(c)) startBranch = 'feature-a';
  else if (/^sim, na worktree ligada, `startBranch` /.test(c)) startBranch = spans(c).at(-1);
  else assert.fail(`unreadable item cell: ${c}`);
  return {
    startBranch,
    waivedOn: c.match(/`mainlineWaived` ([\w-]+)/)?.[1] ?? null,
    where: /na árvore principal/.test(c) ? 'main' : /na worktree ligada/.test(c) ? 'linked' : 'target',
  };
}

// ---- git states -------------------------------------------------------------

let commits = 0;
function commitFile(tree, rel, content) {
  write(tree, rel, content);
  git(tree, ['add', rel]);
  git(tree, ['commit', '-qm', `c${++commits}`]);
}

const runGit = (tree, args, env = {}) =>
  spawnSync('git', args, { cwd: tree, encoding: 'utf8', input: '', env: { ...process.env, GIT_EDITOR: 'true', ...env } });

// A path inside the git dir of `tree` (a linked worktree has its own).
function gitPath(tree, rel) {
  const p = git(tree, ['rev-parse', '--git-path', rel]);
  return isAbsolute(p) ? p : join(tree, p);
}

// Put the tree on `start`: a branch (created from HEAD when missing) or a
// detached HEAD.
function goTo(tree, start) {
  if (start === DETACHED) return git(tree, ['checkout', '-q', '--detach']);
  const known = runGit(tree, ['rev-parse', '--verify', '--quiet', `refs/heads/${start}`]).status === 0;
  return git(tree, known ? ['checkout', '-q', start] : ['checkout', '-qb', start]);
}

// "rebase parado começado em X": `git rebase -i HEAD~1` with `edit`, run on X.
function stoppedRebase(tree, start) {
  goTo(tree, start);
  commitFile(tree, 'c.txt', `${start}\n`);
  const r = runGit(tree, ['rebase', '-i', 'HEAD~1'], { GIT_SEQUENCE_EDITOR: "sed -i -e 's/^pick/edit/'" });
  assert.ok(existsSync(gitPath(tree, 'rebase-merge/head-name')), `fixture: an interactive rebase stopped on ${start}: ${r.stderr}`);
}

// "rebase `--apply` parado em conflito, começado em X".
function stoppedApplyRebase(tree, start) {
  goTo(tree, start);
  git(tree, ['branch', 'rebase-up']);
  commitFile(tree, 'a.txt', `${start}\n`);
  git(tree, ['checkout', '-q', 'rebase-up']);
  commitFile(tree, 'a.txt', 'up\n');
  git(tree, ['checkout', '-q', start]);
  const r = runGit(tree, ['rebase', '--apply', 'rebase-up']);
  assert.ok(r.status !== 0 && existsSync(gitPath(tree, 'rebase-apply/head-name')), `fixture: an --apply rebase stopped in conflict on ${start}: ${r.stderr}`);
}

// "`git am` parado, começado em X": a patch that conflicts with X.
function stoppedAm(tree, start) {
  git(tree, ['checkout', '-qb', 'am-src']);
  commitFile(tree, 'a.txt', 'patch\n');
  const patch = join(tmp('am-patch-'), 'p.patch');
  writeFileSync(patch, git(tree, ['format-patch', '-1', '--stdout']) + '\n');
  git(tree, ['checkout', '-q', 'feature-a']);
  goTo(tree, start);
  commitFile(tree, 'a.txt', 'other\n');
  const r = runGit(tree, ['am', patch]);
  assert.ok(r.status !== 0 && existsSync(gitPath(tree, 'rebase-apply/applying')), `fixture: \`git am\` stopped on ${start}: ${r.stderr}`);
  assert.ok(!existsSync(gitPath(tree, 'rebase-apply/head-name')), 'fixture: `git am` writes no head-name');
}

// "`git bisect` em curso, começado em X".
function bisecting(tree, start) {
  goTo(tree, start);
  for (let i = 0; i < 3; i++) commitFile(tree, 'c.txt', `${i}\n`);
  const r = runGit(tree, ['bisect', 'start', 'HEAD', 'HEAD~3']);
  assert.ok(existsSync(gitPath(tree, 'BISECT_START')), `fixture: bisect in progress from ${start}: ${r.stderr}`);
}

// "`head-name` apagado" / "vazio" / "= `C`" / "= `C` com CRLF", written over
// the `head-name` of the rebase in progress.
function rewriteHeadName(tree, how) {
  const file = gitPath(tree, 'rebase-merge/head-name');
  let m;
  if (how === 'apagado') rmSync(file);
  else if (how === 'vazio') writeFileSync(file, '');
  else if ((m = how.match(/^= `([^`]*)`( com CRLF)?$/))) writeFileSync(file, m[1] + (m[2] ? '\r\n' : '\n'));
  else assert.fail(`unreadable head-name rewrite: ${how}`);
}

// One git state, as the "estado do git" cells phrase it.
function applyState(tree, desc) {
  // "sem aprovação de merge" is the default: no fixture writes an approval.
  const d = desc.replace(/, sem aprovação de merge$/, '');
  let m;
  if ((m = d.match(/^rebase parado começado em (.+)$/))) return stoppedRebase(tree, m[1]);
  if ((m = d.match(/^rebase `--apply` parado em conflito, começado em (.+)$/))) return stoppedApplyRebase(tree, m[1]);
  if ((m = d.match(/^rebase começado em ([^,]+), `head-name` (.+)$/))) {
    stoppedRebase(tree, m[1]);
    return rewriteHeadName(tree, m[2]);
  }
  if (/^`rebase-(merge|apply)\/head-name` = /.test(d)) {
    // Both directories: a rebase stopped on the branch of the first file,
    // then each file written as the cell says.
    const pairs = [...d.matchAll(/`(rebase-(?:merge|apply)\/head-name)` = `([^`]*)`/g)];
    assert.ok(pairs.length >= 2, `unreadable state: ${d}`);
    stoppedRebase(tree, pairs[0][2].replace(/^refs\/heads\//, ''));
    for (const [, rel, content] of pairs) {
      const file = gitPath(tree, rel);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content + '\n');
    }
    return undefined;
  }
  if ((m = d.match(/^`git am` parado, começado em (.+)$/))) return stoppedAm(tree, m[1]);
  if ((m = d.match(/^`git bisect` em curso, começado em (.+)$/))) return bisecting(tree, m[1]);
  return assert.fail(`unreadable git state: ${desc}`);
}

// ---- decisions --------------------------------------------------------------

const decide = (cwd, command) => hook(cwd, 'guard-stage.mjs', { tool_name: 'Bash', tool_input: { command }, cwd, session_id: SESSION });

// "nega", "nega; mensagem contém `a` e `b`", "nega; mensagem não contém `a`",
// "permite".
function check(res, esperado, command) {
  const e = String(esperado);
  if (/^nega/.test(e)) {
    assert.equal(res.decision, 'deny', `must deny: ${command} — ${res.reason}`);
    if (/mensagem não contém/.test(e)) {
      for (const s of spans(e)) assert.ok(!res.reason.includes(s), `the denial must not contain \`${s}\`: ${res.reason}`);
    } else if (/mensagem contém/.test(e)) {
      for (const s of spans(e)) assert.ok(res.reason.includes(s), `the denial contains \`${s}\`: ${res.reason}`);
    } else {
      assert.equal(e, 'nega', `unreadable "esperado": ${e}`);
    }
  } else {
    assert.equal(e, 'permite', `unreadable "esperado": ${e}`);
    assert.equal(res.decision, 'allow', `must allow: ${command} — ${res.reason}`);
  }
}

// AC-3 / AC-6 rows: the command (optionally "rodado de outra worktree" /
// "rodado na worktree ligada [em B]"), the git state of the target tree
// (optionally "árvore principal … em <state>" or "worktree ligada em
// <state>", then "; <clause>" facts about the other tree) and the item.
function rebaseRow(row) {
  const cmdCell = String(row.comando);
  const stateCell = String(row['estado do git na árvore alvo']);
  const [template] = spans(cmdCell);
  assert.ok(template, `no command in: ${cmdCell}`);

  const main = mainTree();
  const runsLinked = /, rodado (de outra worktree|na worktree ligada)/.test(cmdCell);
  const [head, ...clauses] = stateCell.split(';').map((s) => s.trim());
  const linkedHoldsState = /^worktree ligada em /.test(head);
  let linked = null;
  if (runsLinked) {
    // The linked worktree in rebase sits on development (free: main is on
    // feature-a); any other linked worktree is on its own branch worktree-y.
    linked = linkedHoldsState ? linkedWorktree(main, { on: 'development' }) : linkedWorktree(main, { create: 'worktree-y' });
  }
  const stateTree = linkedHoldsState ? linked : main;
  applyState(stateTree, head.replace(/^worktree ligada em /, '').replace(/^árvore principal (\(com subpasta `src`\) )?em /, ''));
  for (const clause of clauses) {
    let m;
    if ((m = clause.match(/^árvore principal em ([\w/-]+)$/))) assert.equal(git(main, ['branch', '--show-current']), m[1], `fixture: ${clause}`);
    else if (clause === 'worktree ligada sem rebase') assert.ok(!existsSync(gitPath(linked, 'rebase-merge')) && !existsSync(gitPath(linked, 'rebase-apply')), `fixture: ${clause}`);
    else assert.fail(`unreadable state clause: ${clause}`);
  }

  const cwd = runsLinked ? linked : main;
  const target = template.includes(MAIN_TREE) ? main : cwd;
  const item = itemOf(row['item ativo na árvore alvo']);
  if (item) putState(item.where === 'main' ? main : item.where === 'linked' ? linked : target, itemState(item));
  return { cwd, command: template.replaceAll(MAIN_TREE, main) };
}

for (const row of specRows('branch-first-guard-hardening', 'AC-3')) {
  test(`AC-3.${row.ex}: ${row.comando} — ${row['estado do git na árvore alvo']} (item: ${row['item ativo na árvore alvo']}) → ${row.esperado}`, () => {
    const { cwd, command } = rebaseRow(row);
    check(decide(cwd, command), row.esperado, command);
  });
}

for (const row of specRows('branch-first-guard-hardening', 'AC-6')) {
  test(`AC-6.${row.ex}: ${row.comando} — ${row['estado do git na árvore alvo']} (item: ${row['item ativo na árvore alvo']}) → ${row.esperado}`, () => {
    const { cwd, command } = rebaseRow(row);
    check(decide(cwd, command), row.esperado, command);
  });
}

// AC-5 rows: "árvore alvo" = "em development" (the main tree, back on
// development), "árvore de item" (on feature-a) or a git state.
for (const row of specRows('branch-first-guard-hardening', 'AC-5')) {
  test(`AC-5.${row.ex}: ${row.comando} — ${row['árvore alvo']} (item: ${row['item ativo']}) → ${row.esperado}`, () => {
    const [command] = spans(row.comando);
    assert.ok(command, `no command in: ${row.comando}`);
    const tree = mainTree();
    const alvo = String(row['árvore alvo']);
    if (alvo === 'em development') git(tree, ['checkout', '-q', 'development']);
    else if (alvo !== 'árvore de item') applyState(tree, alvo);
    const item = itemOf(row['item ativo']);
    assert.ok(!item || item.where === 'target', `AC-5.${row.ex}: the item sits on the target tree`);
    if (item) putState(tree, itemState(item));
    check(decide(tree, command), row.esperado, command);
  });
}
