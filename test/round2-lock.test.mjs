// Feature pipeline-exemplos-autonomia, round 2 ("Adendo da rodada 2"): the
// protected version without the `development` exception (AC-44.m), after a
// rewind (AC-44.p, AC-44.q) and under a pending unlock request (AC-44.r); the
// weakened-test check that trusts only what the test-owner wrote (AC-29.b,
// AC-29.c); the one blunt rule for the protected directories (AC-14.j–m); and
// the heavy-queue variables, denied only where a statement sets one (AC-51.k,
// AC-51.l).
// Run: node --test .claude/hooks/round2-lock.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync, mkdirSync, symlinkSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, write, read, hook, wf, walkTo, git, commitAll } from './test-kit.mjs';
import { snapshotTree } from './gate-diff.mjs';

const A = 'lib/a.test.mjs';
const B = 'lib/b.test.mjs';
const A_DEV = '// old test\n';
const A_NEW = A_DEV + '// AC-1 new red test\n';
const TAMPER = 'tampered by a shell line\n';
const S = '.claude/state';
const PROTECTED = `${S}/protected-tests.json`;
const REQUESTS = `${S}/unlock-requests.json`;
const HISTORY = `${S}/unlock-history.jsonl`;
const SID = 's-1';
const now = () => new Date().toISOString();

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const keep = (root) => (temps.push(root), root);

// `development` holds the old test; the item branch committed the new one and
// then locked it.
function lockedRepo(lock = {}) {
  const root = keep(makeRepo({ [A]: A_DEV, [B]: A_DEV, 'lib/a.mjs': 'x' }));
  write(root, A, A_NEW);
  commitAll(root, 'the item tests');
  const state = { item: 'x', slug: 'x', type: 'feature', flow: 2, stage: 'implementation', session: SID, touched: now() };
  write(root, `${S}/current.json`, JSON.stringify({ ...state, testLock: { files: [A, B], snapshot: snapshotTree(root), ...lock } }));
  return root;
}
// The Bash PostToolUse hook; returns what it told the agent.
function restore(root) {
  const r = hook(root, 'lock-restore.mjs', { session_id: 's-2', hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'true' } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : '';
}
const request = (root, file) => write(root, REQUESTS, JSON.stringify([{ file, reason: 'the spec renamed the field', session: SID, at: now() }]));
const record = (root, file, content) =>
  hook(root, 'unlock-record.mjs', {
    hook_event_name: 'PostToolUse',
    session_id: SID,
    agent_type: 'test-owner',
    tool_name: 'Write',
    tool_input: { file_path: join(root, file), content },
  });
// The test-owner's Write: the tool changes the disk, then the hook records it.
function ownerWrites(root, file, content) {
  write(root, file, content);
  return record(root, file, content);
}
const protectedOf = (root) => JSON.parse(read(root, PROTECTED) ?? '[]').map((e) => [e.file, Buffer.from(e.content, 'base64').toString('utf8')]);

// ---------------------------------------------------------------- AC-44.m

test('AC-44.m: `git checkout development -- <test>` swaps a locked test for the old one — it goes back to the protected version, and the hook says so', () => {
  const root = lockedRepo();
  git(root, ['checkout', 'development', '--', A]);
  assert.equal(read(root, A), A_DEV, 'fixture: the old test is on disk');
  const context = restore(root);
  assert.equal(read(root, A), A_NEW);
  assert.ok(context.includes(A) && /restored/.test(context), context);
  assert.deepEqual(protectedOf(root), [], 'what development holds is never adopted');
});

test('AC-44.m: the same over a version the test-owner wrote — the owner\'s version comes back, not the one of development', () => {
  const root = lockedRepo();
  request(root, A);
  ownerWrites(root, A, A_NEW + '// owner v2\n');
  git(root, ['checkout', 'development', '--', A]);
  restore(root);
  assert.equal(read(root, A), A_NEW + '// owner v2\n');
  assert.deepEqual(protectedOf(root), [[A, A_NEW + '// owner v2\n']]);
});

// ------------------------------------------------------- AC-44.p, AC-44.q

test('AC-44.p: after a rewind and the return to implementation, a test the test-owner had edited before goes back to the reference photographed at re-entry — what a command left on disk is not adopted', () => {
  const root = keep(makeRepo({ [A]: A_DEV, [B]: A_DEV, 'lib/a.mjs': 'x' }));
  walkTo(root, 'implementation', 'feature');
  request(root, A);
  ownerWrites(root, A, A_NEW);
  assert.deepEqual(protectedOf(root), [[A, A_NEW]], 'fixture: the owner edited it before the rewind');
  let r = wf(root, ['stage', 'tests', '--rewind', 'the spec changed']);
  assert.equal(r.status, 0, r.stderr);
  write(root, A, A_NEW + '// rewritten in the tests stage\n');
  r = wf(root, ['stage', 'implementation', '--no-red-check', 'fixture']);
  assert.equal(r.status, 0, r.stderr);
  assert.ok((read(root, HISTORY) ?? '').includes(A), 'fixture: the history still names the file');

  write(root, A, TAMPER);
  const context = restore(root);
  assert.equal(read(root, A), A_NEW + '// rewritten in the tests stage\n');
  assert.ok(context.includes(A), context);
  assert.deepEqual(protectedOf(root), [], 'the tampered content did not become the protected version');
});

test('AC-44.q: the content on disk is adopted only by a lock without a restore reference — the same history under a lock that has one restores the file', () => {
  const history = JSON.stringify({ file: A, at: now(), session: 'older', via: 'test-owner', reason: 'fixture' }) + '\n';

  const old = lockedRepo();
  write(old, HISTORY, history);
  write(old, A, A_NEW + '// owner, old rules\n');
  assert.equal(restore(old), '');
  assert.equal(read(old, A), A_NEW + '// owner, old rules\n', 'old item: adopted once');
  assert.deepEqual(protectedOf(old), [[A, A_NEW + '// owner, old rules\n']]);

  const rewound = lockedRepo();
  const state = JSON.parse(read(rewound, `${S}/current.json`));
  state.testLock.restoreRef = state.testLock.snapshot;
  write(rewound, `${S}/current.json`, JSON.stringify(state));
  write(rewound, HISTORY, history);
  write(rewound, A, TAMPER);
  restore(rewound);
  assert.equal(read(rewound, A), A_NEW, 'a lock with a restore reference adopts nothing');
  assert.deepEqual(protectedOf(rewound), []);
});

test('AC-44.p: an unlock request left pending before a rewind does not survive the return to implementation', () => {
  const root = keep(makeRepo({ [A]: A_DEV, [B]: A_DEV, 'lib/a.mjs': 'x' }));
  walkTo(root, 'implementation', 'feature');
  request(root, A);
  let r = wf(root, ['stage', 'tests', '--rewind', 'the spec changed']);
  assert.equal(r.status, 0, r.stderr);
  r = wf(root, ['stage', 'implementation', '--no-red-check', 'fixture']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(read(root, REQUESTS), null, 'the request ended with the lock it was made under');
  write(root, A, TAMPER);
  restore(root);
  assert.equal(read(root, A), A_DEV);
});

// ---------------------------------------------------------------- AC-44.r

test('AC-44.r: lock-restore running between the test-owner\'s write and its recording leaves the file alone — the owner\'s content is what gets protected; another locked file is still restored', () => {
  const root = lockedRepo();
  request(root, A);
  // The owner's Write landed; its PostToolUse hook has not run yet.
  write(root, A, A_NEW + '// owner edit\n');
  write(root, B, TAMPER);
  const context = restore(root);
  assert.equal(read(root, A), A_NEW + '// owner edit\n', 'not reverted while the request is pending');
  assert.equal(read(root, B), A_DEV, 'a file with no pending request goes back as always');
  assert.ok(!context.includes(A) && context.includes(B), context);

  record(root, A, A_NEW + '// owner edit\n');
  assert.deepEqual(protectedOf(root), [[A, A_NEW + '// owner edit\n']]);
  // Recorded: the request is consumed and the file is protected again.
  write(root, A, TAMPER);
  restore(root);
  assert.equal(read(root, A), A_NEW + '// owner edit\n');
});

test('AC-44.r: a pending request covers only the moment after the write — a file changed while a request sits pending is restored once that moment has passed', () => {
  const root = lockedRepo();
  request(root, A);
  write(root, A, TAMPER);
  // The change is a minute old: no owner write is waiting for its record.
  const old = new Date(Date.now() - 60_000);
  utimesSync(join(root, A), old, old);
  const context = restore(root);
  assert.equal(read(root, A), A_NEW, 'a request left pending does not keep the file changed');
  assert.ok(context.includes(A), context);
});

// -------------------------------------------------------- AC-29.b, AC-29.c

const X = 'server/src/x.spec.ts';
const X_OLD = "it('a', () => {\n  expect(total()).toBe(1);\n});\nit('b', () => {\n  expect(other()).toBe(2);\n});\n";
const X_OWNER = "it('a', () => {\n  expect(total()).toBe(1);\n});\nit('b', () => {\n});\n";
const X_TAMPERED = "it('a', () => {\n});\nit('b', () => {\n});\n";
const DOC = 'docs/features/x.md';
const REASON = 'AC-3 mudou: o caso b saiu da spec';

// An item at round 1 of the gate: the test-owner weakened X on a recorded
// request; `after` is what the disk holds when the round is photographed.
function weakenedRun(after, state = {}, via = 'test-owner') {
  const root = keep(makeRepo({ [X]: X_OLD, [DOC]: `## Testes alterados entre rodadas\n- \`${X}\` — listed by hand\n` }));
  const base = { item: 'x', slug: 'x', type: 'feature', flow: 2, stage: 'validation', session: SID, touched: now(), artifacts: { doc: DOC }, ...state };
  const testLock = { files: [X], snapshot: snapshotTree(root) };
  write(root, `${S}/current.json`, JSON.stringify({ ...base, testLock }));
  write(root, REQUESTS, JSON.stringify([{ file: X, reason: REASON, session: SID, at: now() }]));
  ownerWrites(root, X, X_OWNER);
  write(root, X, after);
  write(root, PROTECTED, JSON.stringify(JSON.parse(read(root, PROTECTED)).map((e) => ({ ...e, via }))));
  write(root, `${S}/current.json`, JSON.stringify({ ...base, testLock, gate: { round: 1, snapshots: [snapshotTree(root)] } }));
  const r = spawnSync(process.execPath, [join(root, '.claude', 'hooks', 'gate-diff.mjs'), 'weakened'], { cwd: root, encoding: 'utf8' });
  return { status: r.status, json: JSON.parse(r.stdout), stderr: r.stderr };
}

test('AC-29.c: flow 2 — a weakening whose content in the compared tree is the version the test-owner wrote is justified as `destravado: <motivo>`', () => {
  const r = weakenedRun(X_OWNER);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.json.unjustified, []);
  assert.ok(r.json.justified.length > 0);
  for (const h of r.json.justified) assert.deepEqual([h.path, h.justification], [X, `destravado: ${REASON}`]);
});

test('AC-29.b: flow 2 — a weakening in a file of the unlock history whose content is NOT the version the test-owner wrote is unjustified, even listed in the doc', () => {
  const r = weakenedRun(X_TAMPERED);
  assert.equal(r.status, 1, JSON.stringify(r.json));
  assert.deepEqual(r.json.justified, []);
  assert.ok(r.json.unjustified.length > 0);
  assert.ok(r.json.unjustified.every((h) => h.path === X));
});

test('AC-29.b: flow 2 — a version adopted from the history is not one the test-owner is recorded to have written', () => {
  const r = weakenedRun(X_OWNER, {}, 'history');
  assert.equal(r.status, 1, JSON.stringify(r.json));
  assert.deepEqual(r.json.justified, []);
});

test('AC-29: an item without `flow` keeps today\'s rule — the unlock history justifies the file, whatever its content', () => {
  const r = weakenedRun(X_TAMPERED, { flow: undefined });
  assert.equal(r.status, 0, JSON.stringify(r.json));
  assert.ok(r.json.justified.length > 0);
  for (const h of r.json.justified) assert.equal(h.justification, `destravado: ${REASON}`);
});

// --------------------------------------------------------- AC-14.j, k, l, m

function guardRepo(stage = 'implementation') {
  const root = keep(makeRepo({ 'a.txt': 'a\n', 'server/src/a.ts': 'a\n', 'docs/n.md': 'n\n' }));
  write(root, `${S}/current.json`, JSON.stringify({ item: 'x', slug: 'x', type: 'fix', flow: 2, stage, session: SID, touched: now() }));
  mkdirSync(join(root, '.git', 'gated-heavy'), { recursive: true });
  return root;
}
const bash = (root, command, extra = {}) => hook(root, 'guard-stage.mjs', { session_id: SID, tool_name: 'Bash', tool_input: { command }, ...extra });
// Every command of `list` must get `want`; the failure lists the ones that did not.
function judged(root, list, want) {
  return list.filter((c) => bash(root, c).decision !== want);
}

const NAMED = [
  'find .claude/state -name "prot*" -delete',
  'cp /tmp/x .claude/state/prot*',
  'rm -rf .claude/state',
  'python3 forge.py .claude/state',
  'cp /tmp/x .claude/st""ate/prot*',
  'cp /tmp/x .claude/st\\ate/prot*',
  'python3 forge.py .claude//state',
  'find .claude/./state -delete',
  'cat `python3 forge.py .claude/state`',
  'D=.claude/state; cd $D && cp /tmp/x protected-tests.json',
  'cd .claude/state && rm protected-tests.json',
  'cd -P .claude/state && cp /tmp/x protected-tests.json',
  'cd -- .claude/state && cp /tmp/x protected-tests.json',
  'pushd .claude/state; cp /tmp/x protected-tests.json',
  'env -C .claude/state rm protected-tests.json',
  'cat /tmp/x > .claude/state/notes.txt',
  'rm -rf .git/gated-heavy',
  'find .git/gated-heavy -delete',
  'git commit -m "clean .claude/state by hand"',
];
test('AC-14.j: a command that is not made only of plain readers and whose text, quotes removed, names .claude/state or gated-heavy is denied', () => {
  assert.deepEqual(judged(guardRepo(), NAMED, 'deny'), []);
});

const MOVED = [
  'cd .claude && cd state && cp /tmp/x protected-tests.json',
  'cd .claude; cd ./state; cp /tmp/x protected-tests.json',
  'cd .claude/hooks/../state && cp /tmp/x protected-tests.json',
  '{ cd .claude && cd state; python3 forge.py; }',
  'if cd .claude; then cd state; python3 forge.py; fi',
  'env -C .claude sh -c "cd state && python3 forge.py"',
  'env --chdir=.claude env -C state python3 forge.py',
  'env --chdir .claude env -Cstate python3 forge.py',
  'cd .git && cd gated-heavy && python3 raise.py',
];
test('AC-14.j: the directories a command moves into are text for the rule — the state directory reached step by step, through `..`, inside `{ … }` or by `env -C` is denied', () => {
  assert.deepEqual(judged(guardRepo(), MOVED, 'deny'), []);
});

test('AC-14.j: a directory reached through a symlink is read as what the disk resolves it to', () => {
  const root = guardRepo();
  symlinkSync(join(root, '.claude'), join(root, 'c'));
  assert.equal(bash(root, 'cd c/state && python3 forge.py').decision, 'deny');
  assert.equal(bash(root, 'cd c/hooks && node wf.mjs get').decision, 'allow', 'control: the link itself is not the matter');
});

// The old "the way out is a plain read" (`cd ../..` allowed inside the state
// directory) is replaced by pipeline-essencial AC-6: `cd` is not a read verb.
test('AC-14.j: a session already inside the state directory runs only plain readers there', () => {
  const root = guardRepo();
  const cwd = join(root, S);
  assert.equal(bash(root, 'python3 forge.py', { cwd }).decision, 'deny');
  assert.equal(bash(root, 'ls', { cwd }).decision, 'allow');
});

const BLIND = [
  'cd .claude/st*e && cp /tmp/x protected-tests.json',
  'cd .claude/st?te && cp /tmp/x protected-tests.json',
  'cd .claude/st[a]te && cp /tmp/x protected-tests.json',
  'cd .claude/{state,} && cp /tmp/x protected-tests.json',
  'cd $D && cp /tmp/x protected-tests.json',
  'cd "$D" && npm test',
  'cd "$(pwd)" && npm test',
  'cd `pwd` && npm test',
  'cd - && npm test',
  'pushd $D; npm test',
  'env -C $D npm test',
  'env --chdir=$D npm test',
  'cd .claude/st*e && cat /tmp/x > protected-tests.json',
];
test('AC-14.k: cd, pushd or env -C to a destination that is not a literal path, followed by anything but a plain read, is denied', () => {
  assert.deepEqual(judged(guardRepo(), BLIND, 'deny'), []);
});

// A command that names the state directory (here by glob) is read by the strict
// list of pipeline-essencial AC-6: a `cd` segment is no read, so it is denied.
// The other destinations do not name the state directory and still pass.
test('AC-14.k: the same destinations followed only by plain reads pass, unless they name the state directory (AC-6)', () => {
  assert.deepEqual(judged(guardRepo(), ['cd $D && ls', 'cd "$(ls -d server)" && cat a.ts | head -3'], 'allow'), []);
  const r = bash(guardRepo(), 'cd .claude/st*e && ls');
  assert.equal(r.decision, 'deny');
  assert.match(r.reason, /^Blocked:/);
});

const GROUPED = [
  '(cd .claude/state; cp /tmp/x protected-tests.json)',
  '(cd .claude && cd state && cp /tmp/x protected-tests.json)',
  '(cd .claude; (cd state; python3 forge.py))',
  'ls && (cd $D; python3 forge.py)',
];
test('AC-14.l: a cd inside a `( … )` subshell is followed like any other', () => {
  assert.deepEqual(judged(guardRepo(), GROUPED, 'deny'), []);
});

const ORDINARY = [
  'cd server && npm run lint:ci',
  'cd .claude/hooks && node --test x.test.mjs',
  'cat .claude/state/current.json',
  'grep -c stage .claude/state/current.json 2>/dev/null',
  'ls .git/gated-heavy',
  'node .claude/hooks/wf.mjs get',
  'node .claude/hooks/gate-mechanic.mjs',
  'node .claude/hooks/heavy-slot.mjs run -- npm --prefix server test',
  'node --test .claude/hooks/state.test.mjs',
  '(cd server && npm run lint:ci)',
  'env -C server npm run lint:ci',
  'cd ~/work && npm test',
  'echo "$(date)" && ls',
  'for f in server/src/*.ts; do node --check "$f"; done',
  'cat <(ls server) > /tmp/out.txt',
  'git commit -m "guard: deny the state directory (see docs)"',
];
test('AC-14.m: ordinary work is not blocked — a cd to a literal directory, the pipeline scripts, a plain read of a state file', () => {
  assert.deepEqual(judged(guardRepo(), ORDINARY, 'allow'), []);
});

// jscpd-tests-state-read AC-3.d / AC-6.f: a leading `cd` joined by `&&` before
// strict reads is a read; a `cd` after a non-cd segment stays denied (AC-4.m).
test('AC-14.m: a cd into the state directory after a non-cd segment is denied with Blocked:, a leading cd before a plain read is not (jscpd-tests-state-read AC-3.d, AC-4.m)', () => {
  const root = guardRepo();
  const denied = 'cd .claude/state && ls && cd ../..';
  const r = bash(root, denied);
  assert.equal(r.decision, 'deny', denied);
  assert.match(r.reason, /^Blocked:/, denied);
  const read = 'cd .claude/state && cat current.json';
  const ok = bash(root, read);
  assert.notEqual(ok.decision, 'deny', `${read}\n${ok.stdout}`);
  assert.doesNotMatch(ok.stdout ?? '', /names the pipeline state directory/, read);
});

test('AC-14.j: a cd into a state directory the command itself creates step by step is followed', () => {
  const root = keep(makeRepo({ 'a.txt': 'a\n' }));
  assert.equal(bash(root, 'cd .claude && mkdir state && cd state && python3 forge.py').decision, 'deny');
});

test('AC-14.m: a cd inside a script, a `( … )` group or an `env -C` does not move what follows — a directory named `state` elsewhere is not the pipeline state', () => {
  const after = 'mkdir -p state && cd state && node -e "1"';
  assert.deepEqual(judged(guardRepo(), [`sh -c "cd .claude && ls"; ${after}`, `(cd .claude && ls); ${after}`, `env -C .claude ls; ${after}`], 'allow'), []);
});

// The copy rules of the guard, where the text rule cannot help: the command
// names no protected directory.
test('AC-14: a copy is judged by the files it lands, not only by the directory it names', () => {
  const specs = guardRepo('specs');
  const landed = ['cp /tmp/a.spec.ts server/', 'cp -rt server/src /tmp/a.ts', 'mv -ft server/src /tmp/a.ts', 'install -Dt server/src /tmp/a.ts', 'cp -tserver/src /tmp/a.ts'];
  assert.deepEqual(judged(specs, landed, 'deny'), []);
  assert.equal(bash(specs, 'cp /tmp/a.md docs/').decision, 'allow', 'control: a copy into docs/ during specs');

  const root = guardRepo();
  write(root, 'evil/state/unlocks.json', '[]');
  const blindly = ['cp /tmp/nope/* .claude', 'cp -r missing-dir .claude/', 'cp -rT evil .claude', 'rsync -a evil/ .claude', 'cp -r evil/. .claude'];
  assert.deepEqual(judged(root, blindly, 'deny'), []);
});

test('AC-14.l: a cd inside a `( … )` group or an `env -C` ends with it — the stage rule resolves the next path from where the command really is', () => {
  const root = guardRepo('specs');
  assert.deepEqual(judged(root, ['(cd server/src && ls); echo x > docs/n.md', 'env -C server/src ls; echo x > docs/n.md'], 'allow'), []);
  assert.deepEqual(
    judged(root, ['(cd server/src && touch a.ts)', 'env -C server/src touch a.ts', '{ cd server/src; touch a.ts; }', 'for f in a b; do touch server/src/a.ts; done'], 'deny'),
    [],
  );
});

// ---------------------------------------------------------- AC-51.k, AC-51.l

const SEAMS = ['HEAVY_SLOT_DIR', 'HEAVY_SYSTEMD_RUN', 'HEAVY_SYSTEMCTL', 'HEAVY_CGROUP_FS'];

for (const name of SEAMS) {
  const quoted = `${name.slice(0, 9)}""${name.slice(9)}`;
  test(`AC-51.k: a command that sets ${name} is denied in every form — assignment, export, env, declare, with quotes in the middle of the name`, () => {
    const root = guardRepo();
    const commands = [
      `${name}=/bin/true node .claude/hooks/heavy-slot.mjs config`,
      `env ${name}=/bin/true node .claude/hooks/heavy-slot.mjs config`,
      `env ${quoted}=/bin/true node .claude/hooks/heavy-slot.mjs config`,
      `${quoted}=/bin/true node .claude/hooks/heavy-slot.mjs config`,
      `export ${name}=/tmp/x; npm test`,
      `export ${name}`,
      `export '${name}'=/tmp/x`,
      `declare -x ${name}=/tmp/x`,
      `${name}+=/x npm test`,
      `A=1 ${name}=/x npm test`,
      `timeout 5 env -i ${name}=/x npm test`,
      `sh -c '${name}=/x npm test'`,
      `(${name}=/x npm test)`,
      `ls; if true; then ${name}=/x npm test; fi`,
    ];
    for (const command of commands) {
      const r = bash(root, command);
      assert.equal(r.decision, 'deny', command);
      assert.ok(r.reason.includes(`\`${name}\``), `the reason names the variable: ${r.reason}`);
    }
  });

  test(`AC-51.l: a command that only names ${name} is allowed — a search, a commit message, a read of the variable`, () => {
    const commands = [
      `grep ${name} file`,
      `grep -rn ${name} .claude/hooks`,
      `grep -c '${name}=' heavy-slot.mjs`,
      `git commit -m "heavy: ${name}=/x is denied by the guard"`,
      `echo $${name}`,
      `node tool.mjs --env ${name}=/x`,
      `export OTHER_${name}=1; ls`,
    ];
    assert.deepEqual(judged(guardRepo(), commands, 'allow'), []);
  });
}
