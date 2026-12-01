// Fix branch-first-guard-hardening, gate round 1 — regressions of the confirmed
// defects. Every line is judged by `guard-stage` on an item tree (stage tests,
// startBranch feature-a, no waiver) and, where it commits, also run for real in
// an independent copy of that tree (a repository of its own, never a worktree of
// the judged one): the branches that hold its commit prove the denial is owed.
//   AC-1  the line may leave the item tree on development/main: a global option
//         that takes a value (`--attr-source <tree>`), a statement the shell runs
//         out of its written order (loop, function, `&`, pipe, `trap`, process
//         substitution, `coproc`), a flag a later `--no-…` cancels (or a create a
//         later one replaces), a verb the shell computes, a word bash rejoins
//         (`\`+newline, `\"`, `$'…'`) or splits (`git</dev/null switch`), a
//         here-document's body, a substitution inside `$((…))`, `-C ""`
//   AC-2  the target tree of `-C` is the one git runs in: `~/…`, a symlink, a
//         directory the line creates; a `-C` the shell computes is denied
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/branch-first-guard-hardening-round1.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { makeRepo, git, write, hook } from './test-kit.mjs';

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
const MAINLINE = ['development', 'main'];

// "árvore de item": development holds the base commit, the tree sits on
// feature-a created from it; `on` checks another branch out afterwards;
// `branches` are created at the base commit.
function tree({ on = null, ahead = false, branches = [] } = {}) {
  const root = makeRepo({ 'a.txt': 'a\n' }, { branch: 'feature-a' });
  temps.push(root);
  // feature-a one commit ahead of development (a reset to it moves development).
  if (ahead) git(root, ['commit', '-q', '--allow-empty', '-m', 'feature work']);
  for (const b of branches) git(root, ['branch', b, 'development']);
  if (on) git(root, ['checkout', '-q', on]);
  return root;
}

// The item the guard reads: in `tests`, started on feature-a, no waiver.
function withItem(root) {
  const state = {
    item: 'meu-item',
    slug: 'meu-item',
    type: 'fix',
    flow: 2,
    stage: 'tests',
    session: SESSION,
    touched: new Date().toISOString(),
    created: new Date().toISOString().slice(0, 10),
    artifacts: { doc: 'docs/fixes/x-meu-item.md', tests: [] },
    startBranch: 'feature-a',
  };
  write(root, '.claude/state/current.json', JSON.stringify(state, null, 2) + '\n');
  return root;
}

const decide = (cwd, command) => hook(cwd, 'guard-stage.mjs', { tool_name: 'Bash', tool_input: { command }, cwd, session_id: SESSION });

// Every `-m x` of a line is a commit of it: run for real, it commits an empty
// commit named probe-commit.
const real = (line) => line.replace(/ -m x(?=$|[\s;&|)}'"])/g, ' -q --allow-empty -m probe-commit');

// Runs the line for real in an independent copy of `template` and returns the
// branches that hold any of its commits (sorted), ['HEAD destacado'] when none
// does, ['sem commit'] when it never committed. `lineFor(copy)` writes the line
// for that copy; `cwdFor(copy)` is where it runs (the copy by default).
function landing(template, lineFor, cwdFor = (copy) => copy) {
  const copy = join(tmp('landing-'), 'tree');
  cpSync(template, copy, { recursive: true });
  spawnSync('bash', ['-c', real(lineFor(copy))], { cwd: cwdFor(copy), encoding: 'utf8', input: '' });
  const shas = git(copy, ['log', '--all', '--format=%H', '--grep=^probe-commit$']).split('\n').filter(Boolean);
  if (!shas.length) return ['sem commit'];
  const on = new Set();
  for (const sha of shas) {
    for (const b of git(copy, ['for-each-ref', '--format=%(refname:short)', '--contains', sha, 'refs/heads']).split('\n').filter(Boolean)) on.add(b);
  }
  return on.size ? [...on].sort() : ['HEAD destacado'];
}

// The line lands a commit on development/main for real, and the guard denies it.
function mustDeny({ on = null, branches = [], line }) {
  const template = tree({ on, branches });
  const lands = landing(template, () => line);
  assert.ok(lands.some((b) => MAINLINE.includes(b)), `fixture: \`${line}\`, run for real, commits on the mainline (it landed on ${JSON.stringify(lands)})`);
  const root = withItem(tree({ on, branches }));
  const res = decide(root, line);
  assert.equal(res.status, 0, `the hook ran: ${res.stderr}`);
  assert.equal(res.decision, 'deny', `\`${line}\` commits on ${JSON.stringify(lands)} for real, and the guard allowed it`);
  assert.equal(git(root, ['branch', '--show-current']), on ?? 'feature-a', 'judging never moves the tree');
  return res;
}

// The line commits off the mainline for real, and the guard allows it.
function mustAllow({ line }) {
  const lands = landing(tree(), () => line);
  assert.ok(!lands.some((b) => MAINLINE.includes(b)), `fixture: \`${line}\` commits off the mainline (it landed on ${JSON.stringify(lands)})`);
  const res = decide(withItem(tree()), line);
  assert.equal(res.decision, 'allow', `\`${line}\` must stay allowed — ${res.reason}`);
}

// ---------------------------------------------------------------- AC-1
// Defect 2: `--attr-source` takes the next word as its value; read as the verb,
// the switch after it went unseen.
test('AC-1 (round 1, global option with a value): `git --attr-source HEAD switch development && git commit -m x` → nega', () => {
  mustDeny({ line: 'git --attr-source HEAD switch development && git commit -m x' });
});

// Its value is taken even when it reads as a verb (a tree-ish named `commit`).
test('AC-1 (round 1, global option with a value): `git --attr-source commit switch development && git commit -m x` → nega', () => {
  mustDeny({ branches: ['commit'], line: 'git --attr-source commit switch development && git commit -m x' });
});

// A global option git does not know may take a value the next git will add:
// the word after it is that value unless it is a verb the guard judges.
test('AC-1 (round 1, unknown global option): `git --frobnicate HEAD switch development && git commit -m x` → nega (fail closed)', () => {
  const res = decide(withItem(tree()), 'git --frobnicate HEAD switch development && git commit -m x');
  assert.equal(res.decision, 'deny', res.reason);
});

// A flag git knows takes no value: the verb after it is the verb, so a read on
// a tree on development is not taken for the commit its operand names.
test('AC-1 (round 1, known global flag): `git --no-pager log -1 -- commit` on an item tree on development → permite', () => {
  const res = decide(withItem(tree({ on: 'development' })), 'git --no-pager log -1 -- commit');
  assert.equal(res.decision, 'allow', res.reason);
});

// Defect 3: statements that run out of their written order.
for (const line of [
  'for i in 1 2; do git commit -m x; git switch development; done',
  'f() { git commit -m x; }; git switch development; f',
  'function f { git commit -m x; }; git switch development; f',
  '{ sleep 0.3; git commit -m x; } & git switch development',
  '{ sleep 0.3; git commit -m x; } | git switch development',
  "trap 'git commit -m x' EXIT; git switch development",
  'echo hi > >(sleep 0.3; git commit -m x); git switch development',
  'coproc { sleep 0.3; git commit -m x; }; git switch development; wait',
]) {
  test(`AC-1 (round 1, out of written order): \`${line}\` → nega`, () => mustDeny({ line }));
}

// Plain `&&` / `;` / `||` keep the written order (AC-1.u): only a move before
// the commit counts there.
test('AC-1 (round 1, out of written order): `;`, a newline, `&&`, `||` and a redirect `2>&1` keep the written order', () => {
  mustAllow({ line: 'git commit -m x; git switch development' });
  mustAllow({ line: 'git commit -m x\ngit switch development' });
  mustAllow({ line: 'git commit -m x 2>&1 && git switch development' });
  mustAllow({ line: 'git commit -m x || true; git switch development' });
});

// Defect 4: a later `--no-…` cancels the flag the guard trusted; a later
// create replaces the first.
for (const line of [
  'git switch -d --no-detach development && git commit -m x',
  'git checkout --detach --no-detach development && git commit -m x',
  'git checkout -p --no-patch development && git commit -m x',
  'git switch -c fix-y --no-create development && git commit -m x',
  'git switch --orphan fix-y --no-orphan development && git commit -m x',
  'git switch -C fix-y --no-force-create development && git commit -m x',
  'git switch -c fix-y -c main && git commit -m x',
  'git checkout -b fix-y -b main && git commit -m x',
]) {
  test(`AC-1 (round 1, cancelled or replaced flag): \`${line}\` → nega`, () => mustDeny({ line }));
}

test('AC-1 (round 1, cancelled or replaced flag): a `--no-…` that cancels none of them keeps the create allowed', () => {
  mustAllow({ line: 'git switch -c fix-y --no-track development && git commit -m x' });
  mustAllow({ line: 'git switch --detach --no-progress development && git commit -m x' });
});

// Defect 5: a verb the shell computes may be a move and may commit.
test('AC-1 (round 1, computed verb): `S=switch; git $S development && git commit -m x` → nega', () => {
  mustDeny({ line: 'S=switch; git $S development && git commit -m x' });
});
for (const line of ['git $(echo commit) -m x', 'C=commit; git $C -m x']) {
  test(`AC-1 (round 1, computed verb): \`${line}\` on a tree on development → nega`, () => mustDeny({ on: 'development', line }));
}

// Defect 6: words bash rejoins or unquotes, and substitutions inside `$((…))`.
for (const line of [
  'git swi\\\ntch development && git commit -m x',
  'git switch develop\\\nment && git commit -m x',
  'git switch "develop\\\nment" && git commit -m x',
  "git status # it's\ngit switch develop\\\nment && git commit -m x",
  ': $(( $(git switch -q development; echo 0) )); git commit -m x',
  'echo $(( `git switch -q development; echo 0` )); git commit -m x',
  'x=$((git switch -q development); (true)); git commit -m x',
  'echo "\\""; git switch development && git commit -m x',
  "echo $'\\''; git switch development && git commit -m x",
]) {
  test(`AC-1 (round 1, words bash rejoins): \`${JSON.stringify(line)}\` → nega`, () => mustDeny({ line }));
}

// Same cause as defect 6 — the words of a line read otherwise than bash reads
// them: an input redirect glued to a word splits it (`git</dev/null switch`
// runs `git switch`), and a here-document's body is lines after its line,
// whose quotes are characters (the `'` of `it's` hid every line after it).
for (const line of [
  'git</dev/null switch development && git commit -m x',
  'git switch</dev/null development && git commit -m x',
  'git<<<x switch development && git commit -m x',
]) {
  test(`AC-1 (round 1, words bash rejoins): \`${line}\` → nega`, () => mustDeny({ line }));
}
for (const line of [
  "cat <<'EOF'\nit's\nEOF\ngit switch development && git commit -m x",
  "cat <<-'EOF'\n\tit's\n\tEOF\ngit switch development && git commit -m x",
  `git commit -q --allow-empty -m "$(cat <<'EOF'\nit's\nEOF\n)"; git switch development && git commit -m x`,
  // The body runs, or expands, where its command runs: before the commit.
  'cat <<EOF && git commit -m x\n$(git switch -q development)\nEOF',
  "bash <<'EOF' && git commit -m x\ngit switch -q development\nEOF",
  "cat <<EOF\nit's $(git switch -q development)\nEOF\ngit commit -m x",
  'cat <<EOF\n"#" $(git switch -q development)\nEOF\ngit commit -m x',
  // `<<` in arithmetic is a shift: no line after it is a body.
  '(( x = 1 << 2 )); git switch development\ngit commit -m x\n2',
  // A here-document never closed: the rest is read as the script it may be
  // (bash closes this one where `$(` closes).
  'x="$(cat <<EOF; git switch -q development\nhi\nEOF)"; git commit -m x',
]) {
  test(`AC-1 (round 1, here-document): ${JSON.stringify(line)} → nega`, () => mustDeny({ line }));
}

// Under a quoted word the body is read as written: its quotes are quotes.
test('AC-1 (round 1, here-document): a quoted body keeps its quotes — no move in a quoted string → permite', () => {
  mustAllow({ line: "cat <<'EOF' && git commit -m x\n'; git switch -q development'\nEOF" });
});

// Defect 7: `-C ""` is a word to git (it stays where it is).
test('AC-1 (round 1, -C ""): `git switch development && git -C "" commit -m x` → nega', () => {
  mustDeny({ line: 'git switch development && git -C "" commit -m x' });
});
test('AC-1 (round 1, -C ""): `git -C "" commit -m x` on a tree on development → nega', () => {
  mustDeny({ on: 'development', line: 'git -C "" commit -m x' });
});

// ---------------------------------------------------------------- AC-2
// Defect 1: the `-C` target is the directory git runs in.

// `~/…` from HOME to the target tree: the shell expands it from $HOME, the
// same variable the guard and the spawned bash inherit from this process.
const fromHome = (t) => `~/${relative(process.env.HOME, t)}`;

// The target (a tree with an item, on development) is reached from another
// tree with no item; the line names the target, so it is written per tree.
function mustDenyAt({ lineFor, ahead = false, item = true }) {
  const from = tree();
  const lands = landing(tree({ on: 'development', ahead }), lineFor, () => from);
  const target = tree({ on: 'development', ahead });
  if (item) withItem(target);
  const line = lineFor(target);
  const res = decide(from, line);
  assert.equal(res.decision, 'deny', `\`${line}\` from a tree without an item must be denied — ${res.reason}`);
  return { lands, res };
}

test('AC-2 (round 1, -C ~/…): `git -C ~/<item tree on development> commit -m x` from a tree without an item → nega', () => {
  const { lands } = mustDenyAt({ lineFor: (t) => `git -C ${fromHome(t)} commit -m x` });
  assert.deepEqual(lands, ['development'], 'fixture: the real commit lands on development of the target');
});

test('AC-2 (round 1, -C ~/…): `git -C ~/<tree on development> reset --hard feature-a`, no item → nega', () => {
  const t = tree({ on: 'development', ahead: true });
  const copy = join(tmp('landing-'), 'tree');
  cpSync(t, copy, { recursive: true });
  const before = git(copy, ['rev-parse', 'development']);
  spawnSync('bash', ['-c', `git -C ${fromHome(copy)} reset -q --hard feature-a`], { cwd: tree(), encoding: 'utf8' });
  assert.notEqual(git(copy, ['rev-parse', 'development']), before, 'fixture: the real reset moves development');
  const res = decide(tree(), `git -C ${fromHome(t)} reset --hard feature-a`);
  assert.equal(res.decision, 'deny', res.reason);
});

test('AC-2 (round 1, -C the shell computes): `T=<item tree on development>; git -C $T commit -m x` → nega', () => {
  const { lands, res } = mustDenyAt({ lineFor: (t) => `T=${t}; git -C $T commit -m x` });
  assert.deepEqual(lands, ['development'], 'fixture: the real commit lands on development of the target');
  assert.match(res.reason, /not a literal path/, res.reason);
});

test('AC-2 (round 1, -C the shell computes): `git -C "$PWD" commit -m x` on an item tree on development → nega', () => {
  mustDeny({ on: 'development', line: 'git -C "$PWD" commit -m x' });
});

test('AC-2 (round 1, -C <symlink>): `git -C <link to the item tree> switch development && git commit -m x` → nega', () => {
  const linkTo = (t) => {
    const link = join(tmp('lnk-'), 'link');
    symlinkSync(t, link);
    return link;
  };
  const lineFor = (t) => `git -C ${linkTo(t)} switch development && git commit -m x`;
  assert.deepEqual(landing(tree(), lineFor), ['development'], 'fixture: the real commit lands on development');
  const root = withItem(tree());
  const res = decide(root, lineFor(root));
  assert.equal(res.decision, 'deny', res.reason);
  assert.equal(git(root, ['branch', '--show-current']), 'feature-a', 'judging never moves the tree');
});

test('AC-2 (round 1, -C a directory the line creates): `mkdir -p sub && git -C sub commit -m x` on an item tree on development → nega', () => {
  mustDeny({ on: 'development', line: 'mkdir -p sub && git -C sub commit -m x' });
});

// The item is read from the target `~/…` names, not from the tree the command
// runs in (AC-2.k): the session's tree is on development with an item, the
// target is on development with none.
test('AC-2 (round 1, -C ~/…): `git -C ~/<tree without an item> commit -m x` from an item tree on development → permite', () => {
  const from = withItem(tree({ on: 'development' }));
  const target = tree({ on: 'development' });
  const res = decide(from, `git -C ${fromHome(target)} commit -m x`);
  assert.equal(res.decision, 'allow', res.reason);
});
