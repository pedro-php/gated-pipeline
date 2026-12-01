// Fix branch-first-guard-hardening, gate round 2 — regressions of the confirmed
// defects. Every line is judged by `guard-stage` on an item tree (stage tests,
// startBranch feature-a, no waiver) and, where it commits, also run for real in
// a fresh tree of its own: the branches that hold its commit prove the
// decision is owed.
//   AC-1  the line may leave the item tree on development/main: `time` before a
//         loop or a function, `-C ""` glued to a redirection, a here-document
//         word read as bash reads it (and, same cause, an ANSI-C string `$'…'`
//         and the `\$`/`` \` `` of a body a shell runs), a here-string fed to a
//         shell, git's global
//         options and flags as git reads them, `#` inside `${…}`, a redirection
//         with `&` before the verb, a line nested past what the guard reads (or
//         a call it fails on: denied, never let through); a here-document fed to
//         a reader is text (allowed)
//   AC-2  a function, a trap or a loop body runs where the shell is when it
//         runs; a `-C` the shell computes on a read is no blind move, and a
//         denial quotes the word as written
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/branch-first-guard-hardening-round2.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, git, write, hook } from './test-kit.mjs';

const SESSION = 's1';
const MAINLINE = ['development', 'main'];
const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

// "árvore de item": development holds the base commit, the tree is on
// feature-a (`on` checks another branch out), and its item (stage tests)
// started on feature-a with no mainline waiver.
function itemTree({ on = null } = {}) {
  const root = makeRepo({ 'a.txt': 'a\n' }, { branch: 'feature-a' });
  temps.push(root);
  if (on) git(root, ['checkout', '-q', on]);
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
  write(root, join('.claude', 'state', 'current.json'), JSON.stringify(state, null, 2) + '\n');
  return root;
}
// Another repository, on development, without an item.
function otherTree() {
  const root = makeRepo({ 'a.txt': 'a\n' }, { branch: null });
  temps.push(root);
  return root;
}

const decide = (cwd, command) => hook(cwd, 'guard-stage.mjs', { tool_name: 'Bash', tool_input: { command }, cwd, session_id: SESSION });

const CM = 'git commit -m x';
const SW = 'git switch development';
const SWCM = SW + ' && ' + CM;

// Runs the line for real (bash -c, from `cwd`); returns the branches of `tree`
// that hold its commit (sorted), [] when it never committed.
function landing(line, cwd, tree = cwd) {
  const real = line.replaceAll('commit -m x', 'commit -q --allow-empty -m probe-commit');
  spawnSync('bash', ['-c', real], { cwd, encoding: 'utf8', input: '' });
  const sha = git(tree, ['log', '--all', '--format=%H', '--grep=^probe-commit$']).split('\n')[0];
  if (!sha) return [];
  return git(tree, ['for-each-ref', '--format=%(refname:short)', '--contains', sha, 'refs/heads']).split('\n').filter(Boolean).sort();
}

// The line commits on development for real (in a fresh item tree), and the
// guard denies it (in another fresh one).
function mustDeny(line) {
  const lands = landing(line, itemTree());
  assert.ok(lands.some((b) => MAINLINE.includes(b)), `fixture: ${JSON.stringify(line)}, run for real, commits on the mainline (it landed on ${JSON.stringify(lands)})`);
  const res = decide(itemTree(), line);
  assert.equal(res.status, 0, `the hook ran: ${res.stderr}`);
  assert.equal(res.decision, 'deny', `${JSON.stringify(line)} commits on ${JSON.stringify(lands)} for real, and the guard allowed it`);
}

// The line commits on feature-a for real, and the guard allows it.
function mustAllow(line) {
  const lands = landing(line, itemTree());
  assert.deepEqual(lands, ['feature-a'], `fixture: ${JSON.stringify(line)}, run for real, commits on feature-a only`);
  const res = decide(itemTree(), line);
  assert.equal(res.status, 0, `the hook ran: ${res.stderr}`);
  assert.equal(res.decision, 'allow', `${JSON.stringify(line)} must stay allowed — ${res.reason}`);
}

// Denied, by the hook's own decision (exit 0), never by a crash.
function deniedCleanly(res, what) {
  assert.deepEqual({ decision: res.decision, status: res.status }, { decision: 'deny', status: 0 }, `${what}: ${res.stderr.split('\n').find((l) => l.includes('Error')) ?? res.reason}`);
}

// ---------------------------------------------------------------- AC-1
// Defect A: `time` (and `time -p`) is a keyword before the command; read as
// the command, the loop or the function after it kept the line in written
// order.
for (const line of [
  'time for b in 1 2; do ' + CM + '; ' + SW + '; done',
  'time -p for b in 1 2; do ' + CM + '; ' + SW + '; done',
  'time function f { ' + CM + '; }; ' + SW + '; f',
]) {
  test(`AC-1 (round 2, time keyword): \`${line}\` → nega`, () => mustDeny(line));
}

// Defect B: a quoted empty word is a word, also glued to a redirection — it is
// not the descriptor of the operator.
for (const line of ['git -C ""</dev/null switch development && ' + CM, 'git -C "">/dev/null switch development && ' + CM]) {
  test(`AC-1 (round 2, -C "" glued to a redirection): \`${line}\` → nega`, () => mustDeny(line));
}

// Defect C: the here-document word as bash reads it — the body closes where
// bash closes it, so what follows is judged (the `'` of `it's` in the body
// hid it).
for (const line of [
  "cat <<$'EOF'\nit's\nEOF\n" + SWCM,
  "cat <<''\nit's\n\n" + SWCM,
  "cat <<EOF\r\nit's\r\nEOF\r\n" + SWCM,
  "cat <<EO\\\nF\nit's\nEOF\n" + SWCM,
  "cat <<$(true)#\nit's\n$(true)#\n" + SWCM,
  // Under an unquoted word, a body line ending in `\` joins the next before
  // the comparison: `E\` + `OF` closes the body.
  'cat <<EOF\nE\\\nOF\n' + SWCM + '\nEOF\n',
  // A here-document inside `$(…)`, fed to a shell: its body is still the
  // script that shell runs when the substitution is read again.
  "X=$(bash <<'EOF'\n" + SW + '\nEOF\n) && ' + CM,
]) {
  test(`AC-1 (round 2, here-document word): ${JSON.stringify(line)} → nega`, () => mustDeny(line));
}

// Defect D: a here-string fed to a shell is the script it runs.
test('AC-1 (round 2, here-string): `bash <<< "git switch development" && git commit -m x` → nega', () => {
  mustDeny('bash <<< "' + SW + '" && ' + CM);
});
test('AC-1 (round 2, here-string): `cat <<< "git switch development" && git commit -m x` → permite (a reader prints it)', () => {
  mustAllow('cat <<< "' + SW + '" && ' + CM);
});

// Defect G: a here-document fed to a reader is text, unless what the reader
// prints runs (a pipe into a shell) or its body expands a substitution.
test('AC-1 (round 2, here-document fed to a reader): `cat > docs/nota.md <<\'EOF\'` with `git switch main` in the body → permite', () => {
  mustAllow("mkdir -p docs && cat > docs/nota.md <<'EOF'\ngit switch main\nEOF\n" + CM);
});
for (const line of ["cat <<'EOF' | bash\n" + SW + '\nEOF\n' + CM, 'cat <<EOF\n$(' + SW + ')\nEOF\n' + CM, "cat <<EOF\nit's $(" + SW + ')\nEOF\n' + CM]) {
  test(`AC-1 (round 2, here-document fed to a reader): ${JSON.stringify(line)} → nega`, () => mustDeny(line));
}

// Under a quoted word nothing in the body is expanded: a `$(…)` there is text.
test('AC-1 (round 2, here-document word): a quoted word keeps the body unexpanded — `cat <<\'EOF\' && git commit -m x` over `$(git switch development)` → permite', () => {
  mustAllow("cat <<'EOF' && " + CM + '\n$(' + SW + ')\nEOF');
});

// Neighbours of defect C, same cause — a word read otherwise than bash reads
// it: a body under an unquoted word reaches its shell with `\$` and `` \` ``
// unescaped (they run there), and an ANSI-C string `$'…'` is the decoded text
// bash runs.
for (const line of ['bash <<EOF && ' + CM + '\necho \\`' + SW + '\\`\nEOF', 'bash <<EOF && ' + CM + '\necho \\$(' + SW + ')\nEOF']) {
  test(`AC-1 (round 2, here-document fed to a shell): ${JSON.stringify(line)} → nega`, () => mustDeny(line));
}
for (const line of [
  "bash -c $'" + SW + "' && " + CM,
  "eval $'" + SW + "' && " + CM,
  "bash <<< $'" + SW + "' && " + CM,
  "bash -c $'git switch develop\\x6dent' && " + CM,
  "bash -c $'" + SW + "\\0 junk' && " + CM,
  "echo $'it\\'s' && " + SWCM,
]) {
  test(`AC-1 (round 2, ANSI-C string): ${JSON.stringify(line)} → nega`, () => mustDeny(line));
}

// Defect F: `--no-literal-pathspecs` is a flag of git; it never swallows the
// `-c`/`-C` after it, and a reading where it takes a value is never the only
// one.
for (const line of ['git --no-literal-pathspecs -c user.name=x switch development && ' + CM, 'git --no-literal-pathspecs -C . switch development && ' + CM]) {
  test(`AC-1 (round 2, global flag): \`${line}\` → nega`, () => mustDeny(line));
}
test('AC-1 (round 2, global flag): `git --no-literal-pathspecs log -1 -- commit` on an item tree on development → permite', () => {
  const res = decide(itemTree({ on: 'development' }), 'git --no-literal-pathspecs log -1 -- commit');
  assert.equal(res.decision, 'allow', res.reason);
});

// Defect L: `--shallow-file` takes the next word as its value; git's table
// (`--attr-source` too) and the words that end git's option parsing
// (`--version`) are read as git reads them, with no over-deny.
test('AC-1 (round 2, global option with a value): `git switch development && git --shallow-file stash commit -m x` → nega', () => {
  mustDeny(SW + ' && git --shallow-file stash commit -m x');
});
for (const line of [
  'git --shallow-file switch development; ' + CM,
  'git --attr-source switch development; ' + CM,
  'git --version switch development; ' + CM,
]) {
  test(`AC-1 (round 2, global option with a value): \`${line}\` → permite (git never switches)`, () => mustAllow(line));
}

// Defect J: a `#` inside `${…}` (or inside a word) opens no comment.
for (const line of ['echo ${x:-a #b} && ' + SWCM, 'echo a#b && ' + SWCM]) {
  test(`AC-1 (round 2, comment): \`${line}\` → nega`, () => mustDeny(line));
}

// Defect M: the `&` of `2>&1` or `&>` belongs to the redirection: it does not
// end the git statement before its verb, nor send it to the background.
for (const line of ['git 2>&1 switch development && ' + CM, 'git &>/dev/null switch development && ' + CM]) {
  test(`AC-1 (round 2, redirection with &): \`${line}\` → nega`, () => mustDeny(line));
}
test('AC-1 (round 2, redirection with &): `git commit -m x &>/dev/null && git switch development` → permite (in written order)', () => {
  mustAllow(CM + ' &>/dev/null && ' + SW);
});

// Defects I and K: a line nested deeper than the guard reads, or a call the
// guard fails on, is denied by the hook (exit 0) — never let through by a
// crash, never judged in part; a switch nested 9 substitutions deep is seen.
test('AC-1 (round 2, past what the guard reads): a `$((` nested 5000 deep in a comment → nega, exit 0', () => {
  const line = SWCM + ' # ' + '$(('.repeat(5000) + '1' + '))'.repeat(5000);
  assert.ok(landing(line, itemTree()).includes('development'), 'fixture: the real commit lands on development');
  deniedCleanly(decide(itemTree(), line), 'a comment nested 5000 deep');
});
test('AC-1 (round 2, past what the guard reads): a `$((` nested 5000 deep → nega, exit 0', () => {
  deniedCleanly(decide(itemTree(), 'echo ' + '$(('.repeat(5000) + '1' + '))'.repeat(5000) + ' && ' + CM), 'arithmetic nested 5000 deep');
});
test('AC-1 (round 2, past what the guard reads): arithmetic nested 40 deep → nega, exit 0', () => {
  deniedCleanly(decide(itemTree(), 'echo ' + '$(('.repeat(40) + '1' + '))'.repeat(40)), 'arithmetic nested 40 deep');
});
test('AC-1 (round 2, past what the guard reads): substitutions nested 40 deep → nega, exit 0', () => {
  deniedCleanly(decide(itemTree(), 'echo ' + '$(echo '.repeat(40) + 'hi' + ')'.repeat(40)), 'substitutions nested 40 deep');
});
test('AC-1 (round 2, past what the guard reads): a git line with more unknown global options than the guard follows → nega, exit 0', () => {
  deniedCleanly(decide(itemTree(), 'git' + ' --zz'.repeat(10) + ' status'), 'ten unknown global options');
});
test('AC-1 (round 2, past what the guard reads): a call the guard fails on (a cwd that is no path) → nega, exit 0', () => {
  const root = itemTree();
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'guard-stage.mjs')], {
    cwd: root,
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: CM }, cwd: 7, session_id: SESSION }),
    encoding: 'utf8',
  });
  let decision = 'allow';
  try {
    decision = JSON.parse(r.stdout).hookSpecificOutput?.permissionDecision ?? 'allow';
  } catch {
    /* no decision printed */
  }
  deniedCleanly({ decision, status: r.status, stderr: r.stderr, reason: r.stdout }, 'a cwd that is a number');
});
test('AC-1 (round 2, past what the guard reads): a switch nested 9 substitutions deep → nega', () => {
  mustDeny('echo ' + '$(echo '.repeat(8) + '$(' + SW + ')' + ')'.repeat(8) + ' && ' + CM);
});

// ---------------------------------------------------------------- AC-2
// Defect E: a function, a trap or a loop body runs where the shell is when it
// runs, not where it is written — judged in every directory the line visits.
const elsewhere = [
  ['a function defined in another tree', (o, it) => 'cd ' + o + ' && f() { ' + CM + '; }; cd ' + it + ' && ' + SW + ' && f'],
  ['a trap set in another tree', (o, it) => 'cd ' + o + " && trap '" + CM + "' EXIT; cd " + it + ' && ' + SW],
  ['a loop body started in another tree', (o, it) => 'cd ' + o + ' && for i in 1 2; do ' + CM + '; cd ' + it + ' && ' + SW + '; done'],
  // The commit is written before the move it runs after: the move made
  // elsewhere is recorded, then the commit judged against it.
  ['a move run elsewhere, after the commit is written', (o, it) => 'g() { ' + CM + '; }; cd ' + o + ' && f() { ' + SW + '; }; cd ' + it + ' && f && g'],
];
for (const [what, lineFor] of elsewhere) {
  test(`AC-2 (round 2, runs where the shell is): ${what} → nega`, () => {
    const ranItem = itemTree();
    const lands = landing(lineFor(otherTree(), ranItem), ranItem);
    assert.ok(lands.includes('development'), `fixture: the real commit lands on development of the item tree (${JSON.stringify(lands)})`);
    const item = itemTree();
    const res = decide(item, lineFor(otherTree(), item));
    assert.equal(res.decision, 'deny', `the commit was judged where it is written, not in the item tree it runs in — ${res.reason}`);
  });
}
// Called from a tree without an item, the function still runs in the item
// tree the line moves to.
test('AC-2 (round 2, runs where the shell is): a function written in a tree without an item, run in the item tree → nega', () => {
  const lineFor = (it) => 'f() { ' + CM + '; }; cd ' + it + ' && ' + SW + ' && f';
  const ranItem = itemTree();
  const ranFrom = otherTree();
  const lands = landing(lineFor(ranItem), ranFrom, ranItem);
  assert.ok(lands.includes('development'), `fixture: the real commit lands on development of the item tree (${JSON.stringify(lands)})`);
  const from = otherTree();
  const res = decide(from, lineFor(itemTree()));
  assert.equal(res.decision, 'deny', `the commit was judged only where it is written — ${res.reason}`);
});

// Defect H: a `-C` the shell computes, on a verb that only reads, moves
// nothing and commits nothing; a denial quotes the word as the line wrote it.
test('AC-2 (round 2, -C the shell computes): `git -C "$PWD" status` → permite', () => {
  const res = decide(itemTree(), 'git -C "$PWD" status');
  assert.equal(res.decision, 'allow', res.reason);
});
test('AC-2 (round 2, -C the shell computes): `git -C "$PWD" log --output=out.txt` (writes a file) → nega', () => {
  assert.equal(decide(itemTree(), 'git -C "$PWD" log --output=out.txt').decision, 'deny');
});
for (const line of ['git -C "$(pwd)" commit -m x', 'cd "$(pwd)" && git commit -m x']) {
  test(`AC-2 (round 2, -C the shell computes): \`${line}\` → nega, quoting \`$(pwd)\`, never the placeholder`, () => {
    const res = decide(itemTree(), line);
    assert.equal(res.decision, 'deny');
    assert.ok(res.reason.includes('"$(pwd)"') && !res.reason.includes('"_"'), res.reason);
  });
}
