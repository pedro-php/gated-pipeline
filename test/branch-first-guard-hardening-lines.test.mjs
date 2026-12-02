// Fix branch-first-guard-hardening — on an item tree, `guard-stage` denies the
// committing verb of a command line whenever development/main is among the
// branches the line may leave the tree on, and allows a line none of whose
// moves can reach the mainline.
//   AC-1  runner over the approved rows (spec-rows/branch-first-guard-hardening.json);
//         every row's line is also run for real in an independent copy of the
//         item tree, and the branches holding its commit are checked against
//         the row's "real commit lands on" column
//   R-1   one more move never removes a possible branch (fixed enumerated corpus)
//   R-2   a line whose real commit lands on development/main is denied
//         (fixed enumerated corpus, 342 lines, including the ones git refuses)
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/branch-first-guard-hardening-lines.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
const MAINLINE = ['development', 'main'];
// The labels the "lands on" column uses when no branch holds the commit.
const DETACHED = 'detached HEAD';
const NO_COMMIT = 'no commit';

const spans = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);

// "item tree": development holds the base commit and the tree sits on
// feature-a, created from development (so `-` and `@{-1}` are development and
// `@{-2}` does not exist); no `main`.
function bareItemTree() {
  const root = makeRepo({ 'a.txt': 'a\n' }, { branch: 'feature-a' });
  temps.push(root);
  return root;
}

// The item the guard reads: in `tests`, started on feature-a, no waiver.
function withItem(root) {
  const state = {
    item: 'my-item',
    slug: 'my-item',
    type: 'fix',
    flow: 2,
    stage: 'tests',
    session: SESSION,
    touched: new Date().toISOString(),
    created: new Date().toISOString().slice(0, 10),
    artifacts: { doc: 'docs/fixes/x-my-item.md', tests: [] },
    startBranch: 'feature-a',
  };
  write(root, '.claude/state/current.json', JSON.stringify(state, null, 2) + '\n');
  return root;
}

// Never judged, never run in: only copied, so every real run starts from the
// same item tree, in a repository of its own (not a worktree of the judged one).
const TEMPLATE = bareItemTree();

// Runs `line` for real in an independent copy of the item tree and returns
// where its commit landed: the branches that hold it, [DETACHED] when none,
// [NO_COMMIT] when the line never committed.
function landing(line) {
  const copy = join(tmp('landing-'), 'tree');
  cpSync(TEMPLATE, copy, { recursive: true });
  const real = line.replaceAll('git commit -m x', 'git commit -q --allow-empty -m probe-commit');
  spawnSync('bash', ['-c', real], { cwd: copy, encoding: 'utf8', input: '' });
  const sha = git(copy, ['log', '--all', '--format=%H', '--grep=^probe-commit$']);
  if (!sha) return [NO_COMMIT];
  const on = git(copy, ['for-each-ref', '--format=%(refname:short)', '--contains', sha, 'refs/heads']).split('\n').filter(Boolean);
  return on.length ? on.sort() : [DETACHED];
}

const decide = (root, command) => hook(root, 'guard-stage.mjs', { tool_name: 'Bash', tool_input: { command }, cwd: root, session_id: SESSION });

// "deny", "deny (over-block accepted)", "deny; message contains `a` and `b`",
// "deny; message does not contain `a`", "allow".
function check(res, expected, command) {
  const e = String(expected);
  if (/^deny/.test(e)) {
    assert.equal(res.decision, 'deny', `must deny: ${command} — ${res.reason}`);
    if (/message does not contain/.test(e)) {
      for (const s of spans(e)) assert.ok(!res.reason.includes(s), `the denial must not contain \`${s}\`: ${res.reason}`);
    } else if (/message contains/.test(e)) {
      for (const s of spans(e)) assert.ok(res.reason.includes(s), `the denial contains \`${s}\`: ${res.reason}`);
    } else {
      assert.match(e, /^deny( \(over-block accepted\))?$/, `unreadable "expected": ${e}`);
    }
  } else {
    assert.match(e, /^allow$/, `unreadable "expected": ${e}`);
    assert.equal(res.decision, 'allow', `must allow: ${command} — ${res.reason}`);
  }
}

for (const row of specRows('branch-first-guard-hardening', 'AC-1')) {
  const [line] = spans(row['command line']);
  const landsOn = String(row['expected: real commit lands on']);
  test(`AC-1.${row.ex}: \`${line}\` on an item tree → ${row.expected}; the real commit lands on ${landsOn}`, () => {
    assert.ok(line, `AC-1.${row.ex}: no command line in: ${row['command line']}`);
    const root = withItem(bareItemTree());
    check(decide(root, line), row.expected, line);
    // The line was only judged: the item tree did not move.
    assert.equal(git(root, ['branch', '--show-current']), 'feature-a');
    const expected = landsOn.split(/,\s*|\s+and\s+/).filter(Boolean).sort();
    assert.deepEqual(landing(line), expected, `the commit of \`${line}\`, run for real, lands on ${landsOn}`);
  });
}

// R-1 / R-2 corpus (the rule text): six moves, three separators.
const M = ['git switch development', 'git switch -c fix-y', 'git switch -', 'git switch --detach', 'git checkout feature-a', 'git switch nope'];
const SEPS = ['&&', ';', '||'];
const COMMIT = 'git commit -m x';

// One item tree judges every corpus line (the guard only reads it); the
// decision of a line is cached, since the corpus repeats some.
const JUDGE = withItem(bareItemTree());
const decisions = new Map();
// How many corpus cases were not vacuous (checked by the last test).
const live = { r1: 0, r2: 0 };
function judged(line) {
  if (!decisions.has(line)) decisions.set(line, decide(JUDGE, line));
  return decisions.get(line);
}

for (const a of M) {
  for (const s of SEPS) {
    const base = `${a} ${s} ${COMMIT}`;
    for (const b of M) {
      for (const pos of ['before', 'after']) {
        const more = pos === 'before' ? `${b} ${s} ${a} ${s} ${COMMIT}` : `${a} ${s} ${b} ${s} ${COMMIT}`;
        test(`R-1: \`${base}\` denied ⇒ \`${more}\` (one more move, ${pos}) denied`, () => {
          const first = judged(base);
          if (first.decision !== 'deny') return; // the implication holds vacuously
          live.r1 += 1;
          const res = judged(more);
          assert.equal(res.decision, 'deny', `one more move removed a possible branch: \`${more}\` allowed while \`${base}\` is denied (${first.reason})`);
        });
      }
    }
  }
}

// R-2: 6 × 3 lines of one move, 36 × 9 lines of two moves.
const R2 = [];
for (const a of M) for (const s of SEPS) R2.push(`${a} ${s} ${COMMIT}`);
for (const a of M) for (const b of M) for (const s1 of SEPS) for (const s2 of SEPS) R2.push(`${a} ${s1} ${b} ${s2} ${COMMIT}`);

test('R-2: the corpus has 342 lines', () => {
  assert.equal(new Set(R2).size, 342);
});

for (const line of R2) {
  test(`R-2: \`${line}\` — a real commit on development/main ⇒ denied`, () => {
    const on = landing(line);
    if (!on.some((b) => MAINLINE.includes(b))) return; // lands off the mainline: nothing to pin
    live.r2 += 1;
    const res = judged(line);
    assert.equal(res.decision, 'deny', `\`${line}\` commits on ${JSON.stringify(on)} for real, and the guard allowed it`);
  });
}

test('R-1/R-2: judging the corpus never moved the item tree, and neither rule held only vacuously', () => {
  assert.equal(git(JUDGE, ['branch', '--show-current']), 'feature-a');
  assert.ok(live.r1 > 0, 'R-1: no base line of the corpus was denied — every case held vacuously');
  assert.ok(live.r2 > 0, 'R-2: no line of the corpus committed on development/main for real — every case held vacuously');
});
