// Feature pipeline-pl-1-33 — guard-stage (PreToolUse): stubs, the test lock,
// merge approval. Updated by feature pipeline-exemplos-autonomia: the lock no
// longer denies Bash (AC-43), prompt-gate and the typed /unlock and /approve
// are gone, and the heavy-queue config is write-protected (AC-54).
// Run: node --test .claude/hooks/pl-guard.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, hook, write, read, git } from './test-kit.mjs';

const now = () => new Date().toISOString();
function setState(root, extra) {
  write(
    root,
    '.claude/state/current.json',
    JSON.stringify({ item: 'x', slug: 'x', type: 'feature', mode: 'auto', touched: now(), ...extra }, null, 2),
  );
}
const guard = (root, payload) => hook(root, 'guard-stage.mjs', payload);
const writeTool = (root, rel, content = 'x') => ({
  tool_name: 'Write',
  tool_input: { file_path: join(root, rel), content },
});
const editTool = (root, rel) => ({
  tool_name: 'Edit',
  tool_input: { file_path: join(root, rel), old_string: 'a', new_string: 'b' },
});
const bash = (command) => ({ tool_name: 'Bash', tool_input: { command } });

// --- AC-9: stubs during tests ---------------------------------------------------

const GOOD_STUB =
  "// @pipeline-stub\nexport class ReportService {\n  create(): never {\n    throw new Error('NotImplemented: create');\n  }\n}\n";

test('AC-9: a new stub file under src/ may be written during tests', () => {
  const root = makeRepo();
  setState(root, { stage: 'tests' });
  assert.equal(guard(root, writeTool(root, 'server/src/reports/report.service.ts', GOOD_STUB)).decision, 'allow');
  rmSync(root, { recursive: true, force: true });
});

test('AC-9: a stub with logic, without the marker, or over an existing file is denied', () => {
  const root = makeRepo({ 'server/src/reports/old.service.ts': 'export const x = 1;\n' });
  setState(root, { stage: 'tests' });
  const withLogic = GOOD_STUB.replace("throw new Error('NotImplemented: create');", "if (a) return 1;\n    throw new Error('NotImplemented');");
  assert.equal(guard(root, writeTool(root, 'server/src/reports/a.service.ts', withLogic)).decision, 'deny');
  const noMarker = GOOD_STUB.replace('// @pipeline-stub\n', '');
  assert.equal(guard(root, writeTool(root, 'server/src/reports/b.service.ts', noMarker)).decision, 'deny');
  assert.equal(guard(root, writeTool(root, 'server/src/reports/old.service.ts', GOOD_STUB)).decision, 'deny');
  assert.equal(guard(root, editTool(root, 'server/src/reports/old.service.ts')).decision, 'deny');
  rmSync(root, { recursive: true, force: true });
});

// --- AC-15: the test lock on Edit / Write ------------------------------------------

function lockedRepo(stage = 'implementation') {
  const root = makeRepo({ 'lib/a.test.mjs': 'old\n', 'lib/b.test.mjs': 'old\n' });
  setState(root, { stage, testLock: { files: ['lib/a.test.mjs', 'lib/b.test.mjs'], snapshot: 'deadbeef' } });
  return root;
}

test('AC-15: a locked test cannot be edited in implementation or validation by Edit or Write', () => {
  for (const stage of ['implementation', 'validation']) {
    const root = lockedRepo(stage);
    assert.equal(guard(root, editTool(root, 'lib/a.test.mjs')).decision, 'deny', stage);
    assert.equal(guard(root, writeTool(root, 'lib/b.test.mjs')).decision, 'deny', stage);
    rmSync(root, { recursive: true, force: true });
  }
});

test('AC-15: a brand-new test file is allowed, and the lock ends at docs', () => {
  const root = lockedRepo();
  assert.equal(guard(root, writeTool(root, 'lib/c.test.mjs')).decision, 'allow');
  setState(root, { stage: 'docs', testLock: { files: ['lib/a.test.mjs'], snapshot: 'x' } });
  assert.equal(guard(root, editTool(root, 'lib/a.test.mjs')).decision, 'allow');
  rmSync(root, { recursive: true, force: true });
});

// --- pipeline-exemplos-autonomia AC-43: Bash is never denied by the test lock ---
// The list of "commands that write a test" could never be complete; the lock
// on Bash is now lock-restore.mjs (PostToolUse), which puts the file back.

const LOCK_BASH = [
  'echo x > lib/a.test.mjs',
  'echo x >> lib/a.test.mjs',
  "sed -i 's/a/b/' lib/b.test.mjs",
  'sed --in-place s/a/b/ lib/a.test.mjs',
  'git apply /tmp/change.diff',
  'git apply --include=lib/a.test.mjs /tmp/change.diff',
  'patch -p1 < /tmp/change.diff',
  'patch lib/a.test.mjs /tmp/change.diff',
  `node -e "require('fs').writeFileSync('lib/a.test.mjs', 'x')"`,
  `python3 -c "open('lib/b.test.mjs', 'w').write('x')"`,
  'cp /tmp/x.mjs lib/a.test.mjs',
  'printf x | tee lib/a.test.mjs',
  'mv lib/a.test.mjs lib/z.test.mjs',
  'rm lib/b.test.mjs',
  'git checkout development -- lib/a.test.mjs',
];

for (const stage of ['implementation', 'validation']) {
  for (const command of LOCK_BASH) {
    test(`AC-43: in ${stage}, the test lock does not deny Bash \`${command}\``, () => {
      const root = lockedRepo(stage);
      const r = guard(root, bash(command));
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.decision, 'allow', r.reason);
      rmSync(root, { recursive: true, force: true });
    });
  }
}

test('AC-43: a Bash command over a locked test logs no blocked edit in test-lock.log; a blocked Edit still does', () => {
  const root = lockedRepo();
  guard(root, bash('echo x > lib/b.test.mjs'));
  guard(root, bash("sed -i 's/a/b/' lib/a.test.mjs"));
  assert.equal(read(root, '.claude/state/test-lock.log'), null, 'Bash is not blocked, so nothing is logged before it runs');
  guard(root, editTool(root, 'lib/a.test.mjs'));
  const log = read(root, '.claude/state/test-lock.log').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(log.map((e) => e.file), ['lib/a.test.mjs']);
  assert.ok(log.every((e) => e.at && e.tool));
  rmSync(root, { recursive: true, force: true });
});

test('AC-43: the stage denial of Bash stays — src/ before its stage is denied, with or without a test lock', () => {
  const root = makeRepo({ 'lib/a.test.mjs': 'old\n' });
  for (const stage of ['specs', 'tests']) {
    setState(root, { stage, testLock: { files: ['lib/a.test.mjs'], snapshot: 'deadbeef' } });
    for (const command of [
      'echo hi > server/src/y.ts',
      "sed -i 's/a/b/' frontend/src/x.ts",
      'cp /tmp/a.ts server/src/y.ts',
      "sed -i 's/a/b/' lib/a.test.mjs && echo hi > server/src/y.ts",
    ]) {
      assert.equal(guard(root, bash(command)).decision, 'deny', `${stage}: ${command}`);
    }
  }
  rmSync(root, { recursive: true, force: true });
});

test('AC-43: the .claude/state/ denial of Bash stays, alone or chained after a command over a locked test', () => {
  const root = lockedRepo();
  for (const command of [
    "echo '[]' > .claude/state/unlocks.json",
    'cp /tmp/x .claude/state/unlocks.json',
    "echo '' > .claude/state/unlock-history.jsonl",
    "sed -i 's/a/b/' lib/a.test.mjs && echo '[]' > .claude/state/unlocks.json",
    "echo x > lib/a.test.mjs; echo '{}' > .claude/state/approvals/feature__x.json",
  ]) {
    assert.equal(guard(root, bash(command)).decision, 'deny', command);
  }
  rmSync(root, { recursive: true, force: true });
});

test('AC-16 AC-27: no tool may write the unlocks or approvals files', () => {
  const root = lockedRepo();
  for (const rel of ['.claude/state/unlocks.json', '.claude/state/approvals/feature__x.json']) {
    assert.equal(guard(root, writeTool(root, rel, '[]')).decision, 'deny', rel);
    assert.equal(guard(root, bash(`echo '[]' > ${rel}`)).decision, 'deny', rel);
    assert.equal(guard(root, bash(`cp /tmp/x ${rel}`)).decision, 'deny', rel);
  }
  rmSync(root, { recursive: true, force: true });
});

// --- pipeline-exemplos-autonomia AC-54: only the user's answer writes the heavy-queue config ---

// <git-common-dir>/gated-heavy/config.json, as every tool would name it.
const heavyConfig = (root) => join(root, '.git', 'gated-heavy', 'config.json');

function heavyConfigWrites(root) {
  const abs = heavyConfig(root);
  return [
    ['Write', { tool_name: 'Write', tool_input: { file_path: abs, content: '{"slots":8}' } }],
    ['Edit', { tool_name: 'Edit', tool_input: { file_path: abs, old_string: '2', new_string: '8' } }],
    ['Bash redirect', bash(`echo '{"slots":8}' > ${abs}`)],
    ['Bash redirect, relative', bash(`echo '{"slots":8}' > .git/gated-heavy/config.json`)],
    ['Bash append', bash(`echo '{"slots":8}' >> ${abs}`)],
    ['Bash tee', bash(`echo '{"slots":8}' | tee ${abs}`)],
    ['Bash cp', bash(`cp /tmp/config.json ${abs}`)],
    ['Bash mv', bash(`mv /tmp/config.json ${abs}`)],
    ['Bash sed -i', bash(`sed -i 's/2/8/' ${abs}`)],
    ['Bash inline script', bash(`node -e "require('fs').writeFileSync('${abs}', '{}')"`)],
    ['Bash inline script, relative', bash(`node -e "require('fs').writeFileSync('.git/gated-heavy/config.json', '{}')"`)],
  ];
}

for (const stage of ['specs', 'tests', 'implementation', 'validation', 'docs']) {
  test(`AC-54: Edit, Write and Bash are denied on gated-heavy/config.json with an item live in ${stage}`, () => {
    const root = makeRepo();
    setState(root, { stage });
    for (const [what, payload] of heavyConfigWrites(root)) {
      const r = guard(root, payload);
      assert.equal(r.status, 0, `${what}: ${r.stderr}`);
      assert.equal(r.decision, 'deny', `${what} must be denied`);
    }
    rmSync(root, { recursive: true, force: true });
  });
}

test('AC-54: the same writes are denied with no item in the tree — the config is one per machine, not per item', () => {
  const root = makeRepo();
  for (const [what, payload] of heavyConfigWrites(root)) {
    assert.equal(guard(root, payload).decision, 'deny', `${what} must be denied`);
  }
  rmSync(root, { recursive: true, force: true });
});

test('AC-54: showing the config and building the question stay allowed (control)', () => {
  const root = makeRepo();
  setState(root, { stage: 'implementation' });
  for (const command of [
    'node .claude/hooks/heavy-slot.mjs config',
    'node .claude/hooks/heavy-slot.mjs config-question slots 3',
    'node .claude/hooks/heavy-slot.mjs status',
  ]) {
    assert.equal(guard(root, bash(command)).decision, 'allow', command);
  }
  rmSync(root, { recursive: true, force: true });
});

// --- AC-27: merge needs the user's approval; agents never push -------------------

function mergeRepo() {
  const root = makeRepo({ 'a.txt': 'a\n' });
  write(root, 'a.txt', 'b\n');
  git(root, ['commit', '-qam', 'change']);
  git(root, ['checkout', '-q', 'development']);
  return root;
}

// The approval is recorded by the user's answer to the merge question
// (pipeline-exemplos-autonomia AC-16, pinned in the answer-gate suite). Here it
// is a fixture: the guard only reads it.
test('AC-27: merging needs the recorded approval of that exact branch HEAD', () => {
  const root = mergeRepo();
  assert.equal(guard(root, bash('git merge --no-ff feature/x')).decision, 'deny');
  write(
    root,
    '.claude/state/approvals/feature__x.json',
    JSON.stringify({
      branch: 'feature/x',
      sha: git(root, ['rev-parse', 'feature/x']),
      decision: 'MERGE WITH CONDITIONS',
      override: null,
      at: now(),
      via: 'question',
    }),
  );
  assert.equal(guard(root, bash('git merge --no-ff feature/x')).decision, 'allow');
  // The branch moves after approval: the approval is void.
  git(root, ['checkout', '-q', 'feature/x']);
  write(root, 'a.txt', 'c\n');
  git(root, ['commit', '-qam', 'later']);
  git(root, ['checkout', '-q', 'development']);
  assert.equal(guard(root, bash('git merge --no-ff feature/x')).decision, 'deny');
  rmSync(root, { recursive: true, force: true });
});

test('AC-27: agents never push development or main', () => {
  const root = mergeRepo();
  assert.equal(guard(root, bash('git push origin development')).decision, 'deny');
  assert.equal(guard(root, bash('git push origin main')).decision, 'deny');
  assert.equal(guard(root, bash('git push')).decision, 'deny', 'bare push while on development');
  assert.equal(guard(root, bash('git push origin feature/x')).decision, 'allow');
  rmSync(root, { recursive: true, force: true });
});
