// Feature pipeline-exemplos-autonomia, round 1 — the text rule of
// guard-stage.mjs for Bash: a write hidden in a command substitution
// (AC-14.g), a `cd` into a protected directory followed by anything but a
// plain read (AC-14.h, AC-14.i), and the test seams of the heavy queue that
// switch off its memory limit (AC-51.k).
// Run: node --test .claude/hooks/guard-text-rule.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, hook, write } from './test-kit.mjs';

const S = '.claude/state';
const SPEC = `${S}/spec-approval.json`;
const HEAVY_DIR = '.git/gated-heavy';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

// A tree with an item in `implementation` (every file class writable, so a
// denial can only come from the protected paths), the state directory and the
// heavy-queue directory on disk.
function repo() {
  const root = makeRepo({ 'a.txt': 'a\n' });
  temps.push(root);
  write(root, `${S}/current.json`, JSON.stringify({ item: 'x', slug: 'x', type: 'fix', flow: 2, stage: 'implementation', session: 's-1', touched: new Date().toISOString() }));
  mkdirSync(join(root, S, 'approvals'), { recursive: true });
  mkdirSync(join(root, HEAVY_DIR), { recursive: true });
  return root;
}
const bash = (root, command) => hook(root, 'guard-stage.mjs', { session_id: 's-1', tool_name: 'Bash', tool_input: { command } });

// ---------------------------------------------------------------- AC-14.g

const HIDDEN = [
  ['backticks', 'cat `echo a > ' + SPEC + '`'],
  ['"$(…)" inside double quotes', `cat "$(echo a > ${SPEC})"`],
  ['<(…)', `cat <(echo a > ${SPEC})`],
  ['>(…)', `echo a > >(tee ${S}/approvals/x.json)`],
  ['$(…) as an operand, writing with tee', `cat x $(tee ${S}/approvals/x)`],
  ['a substitution inside a substitution', `cat "$(cat $(echo a > ${SPEC}))"`],
  ['a substitution inside a script given to a shell', `sh -c 'cat $(rm ${SPEC})'`],
  ['the heavy-queue limits file', 'cat `echo {} > ' + HEAVY_DIR + '/config.json`'],
];
for (const [name, command] of HIDDEN) {
  test(`AC-14.g: a write hidden in a command substitution that names a protected path is denied — ${name}`, () => {
    const r = bash(repo(), command);
    assert.equal(r.decision, 'deny', `${command}\n${r.stdout}`);
  });
}

// pipeline-essencial AC-6 replaced "a plain read inside a substitution passes"
// for commands that name the state directory: `$` outside single quotes,
// backticks and `<(` are blocked there, whatever runs inside.
test('AC-6: a command that names the state directory and uses a substitution is denied, even when only plain reads run inside it', () => {
  const root = repo();
  for (const command of [
    `cat $(ls ${S})`,
    'grep -c stage `ls ' + S + '/current.json`',
    `diff <(cat ${S}/current.json) <(cat ${S}/current.json)`,
    `cat ${S}/current.json | head -$((1 + 2))`,
  ]) {
    const r = bash(root, command);
    assert.equal(r.decision, 'deny', command);
    assert.ok(r.reason.startsWith('Blocked:'), `${command}\n${r.reason}`);
  }
});

test('AC-14.g: a substitution that names no protected path passes, and a `$(…)` in single quotes is a pattern, not a substitution', () => {
  const root = repo();
  for (const command of [
    'echo "$(date)" > notes.txt',
    // Arithmetic computes, it runs nothing.
    'head -$((1 + 2)) a.txt',
    // Single quotes: the text is a pattern, not a substitution (AC-6 allows `$` inside single quotes).
    `grep '$(rm x)' ${S}/current.json`,
  ])
    assert.equal(bash(root, command).decision, 'allow', command);
});

test('AC-14.g: a write hidden in a substitution is still a write for the stage rule — src/ before its stage', () => {
  const root = makeRepo({ 'server/src/a.ts': 'a\n' });
  temps.push(root);
  write(root, `${S}/current.json`, JSON.stringify({ item: 'x', slug: 'x', type: 'fix', flow: 2, stage: 'specs', session: 's-1', touched: new Date().toISOString() }));
  assert.equal(bash(root, 'cat "$(echo x > server/src/a.ts)"').decision, 'deny');
  assert.equal(bash(root, 'cat "$(cat server/src/a.ts)"').decision, 'allow', 'control: a read inside a substitution');
});

// ---------------------------------------------------------------- AC-14.h

const INSIDE = [
  `cd ${S} && node -e "require('fs').writeFileSync('spec-approval' + '.json', '{}')"`,
  `cd ${S} && python3 forge.py`,
  `cd .claude && cd state && python3 forge.py`,
  `cd ${S}/approvals && python3 forge.py`,
  `pushd ${S}; sh -c 'python3 forge.py'`,
  `cd ${S} && ls | xargs rm`,
  `cd ${S} && cat $(python3 forge.py)`,
];
for (const command of INSIDE) {
  test(`AC-14.h: cd into the state directory followed by a command that is not a plain read is denied — ${command}`, () => {
    const r = bash(repo(), command);
    assert.equal(r.decision, 'deny', r.stdout);
  });
}

test('AC-14.h: cd into a state directory the command itself creates is judged the same', () => {
  const root = makeRepo({ 'a.txt': 'a\n' });
  temps.push(root);
  assert.equal(bash(root, `mkdir -p ${S} && cd ${S} && python3 forge.py`).decision, 'deny');
});

// jscpd-tests-state-read AC-3.d/n, AC-6.f: a leading `cd` joined by `&&` before
// plain reads is a read; a `cd` followed by `;` stays denied (AC-4.i).
test('AC-6: cd into the state directory joined by && before plain reads passes, joined by ; is denied', () => {
  const root = repo();
  for (const command of [`cd ${S} && ls`, `cd ${S} && cat current.json | head -3`]) {
    const r = bash(root, command);
    assert.notEqual(r.decision, 'deny', `${command}\n${r.stdout}`);
    assert.doesNotMatch(r.stdout ?? '', /names the pipeline state directory/, command);
  }
  const command = `cd ${S}; grep -c stage current.json`;
  const r = bash(root, command);
  assert.equal(r.decision, 'deny', command);
  assert.ok(r.reason.startsWith('Blocked:'), `${command}\n${r.reason}`);
});

test('AC-14.h: a cd elsewhere under .claude passes', () => {
  assert.equal(bash(repo(), 'cd .claude/hooks && node wf.mjs get').decision, 'allow');
});

// Round 2 (AC-14.j) replaced "a command that left the directory passes": the
// rule reads the text, not where each statement runs.
test('AC-14.j: a command that names the state directory and runs anything but plain readers is denied, even after it left the directory', () => {
  const root = repo();
  for (const command of [`cd ${S} && ls && cd ../.. && node -e "1"`, `sh -c 'cd ${S} && ls'; node -e "1"`])
    assert.equal(bash(root, command).decision, 'deny', command);
});

// ---------------------------------------------------------------- AC-14.i

const HEAVY = [
  `cd ${HEAVY_DIR} && echo '{"slots":8}' > config.json`,
  `cd ${HEAVY_DIR} && node -e "require('fs').writeFileSync('config' + '.json', '{}')"`,
  `cd .git && cd gated-heavy && python3 raise.py`,
];
for (const command of HEAVY) {
  test(`AC-14.i: cd into gated-heavy and a write of config.json is denied — ${command}`, () => {
    const r = bash(repo(), command);
    assert.equal(r.decision, 'deny', r.stdout);
  });
}

test('AC-14.i: cd into gated-heavy followed only by plain reads passes', () => {
  const root = repo();
  assert.equal(bash(root, `cd ${HEAVY_DIR} && ls && cat config.json`).decision, 'allow');
});

// ---------------------------------------------------------------- AC-51.k

for (const name of ['HEAVY_SYSTEMD_RUN', 'HEAVY_SYSTEMCTL', 'HEAVY_CGROUP_FS']) {
  test(`AC-51.k: a Bash command that sets ${name} is denied — it is a test seam that switches off the memory limit`, () => {
    const root = repo();
    for (const command of [
      `${name}=/bin/true node .claude/hooks/heavy-slot.mjs run -- npm test`,
      `export ${name}=/tmp/fake; npm --prefix server test`,
      `env ${name}=x node .claude/hooks/gate-mutate.mjs`,
    ]) {
      const r = bash(root, command);
      assert.equal(r.decision, 'deny', command);
      assert.ok(r.reason.includes(name), `the reason names the variable: ${r.reason}`);
    }
    // Round 2 (AC-51.l): reading the variable sets nothing.
    assert.equal(bash(root, `echo $${name}`).decision, 'allow');
  });
}

test('AC-51.k: the variables that only tighten the queue are still free to name', () => {
  assert.equal(bash(repo(), 'HEAVY_SLOTS=1 node .claude/hooks/heavy-slot.mjs config').decision, 'allow');
});
