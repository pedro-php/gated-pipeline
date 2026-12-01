// Feature pipeline-exemplos-autonomia — approvals are written by the
// answer-gate hook only. AC-14: no tool writes `.claude/state/spec-approval.json`
// or `.claude/state/approvals/`, and no Bash command may run `answer-gate`.
// AC-17: the typed `/approve` and `/unlock` (prompt-gate, the two skills, the
// UserPromptSubmit hook) are gone.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/approval-guard.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRepo, hook, write } from './test-kit.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const HOOKS = dirname(fileURLToPath(import.meta.url));
const REPO = join(HOOKS, '..', '..');
const SPEC = '.claude/state/spec-approval.json';
const MERGE = '.claude/state/approvals/f.json';

// The two places an agent could forge an approval from: an item tree in the
// middle of its run (any stage that may write code), and the main checkout on
// `development`, where merge approvals live and no item is active.
const TREES = {
  'item in implementation': () => {
    const root = makeRepo({ 'a.txt': 'a\n' });
    write(
      root,
      '.claude/state/current.json',
      JSON.stringify({ item: 'x', slug: 'x', type: 'feature', flow: 2, stage: 'implementation', session: 's-1', touched: new Date().toISOString() }),
    );
    return root;
  },
  'item in specs': () => {
    const root = makeRepo({ 'a.txt': 'a\n' });
    write(
      root,
      '.claude/state/current.json',
      JSON.stringify({ item: 'x', slug: 'x', type: 'feature', flow: 2, stage: 'specs', session: 's-1', touched: new Date().toISOString() }),
    );
    return root;
  },
  'main checkout, no active item': () => makeRepo({ 'a.txt': 'a\n' }, { branch: null }),
};

const ctx = { session_id: 's-1', permission_mode: 'default' };
const guard = (root, payload) => hook(root, 'guard-stage.mjs', { ...ctx, ...payload }).decision;
const bash = (root, command) => guard(root, { tool_name: 'Bash', tool_input: { command } });
const writeTool = (root, rel) => guard(root, { tool_name: 'Write', tool_input: { file_path: join(root, rel), content: '{}' } });
const editTool = (root, rel) => guard(root, { tool_name: 'Edit', tool_input: { file_path: join(root, rel), old_string: 'a', new_string: 'b' } });

for (const [where, make] of Object.entries(TREES)) {
  const tree = () => {
    const root = make();
    temps.push(root);
    return root;
  };

  test(`AC-14.a: Write in .claude/state/spec-approval.json is denied (${where})`, () => {
    const root = tree();
    assert.equal(writeTool(root, SPEC), 'deny');
    assert.equal(editTool(root, SPEC), 'deny', 'Edit too');
    assert.equal(writeTool(root, MERGE), 'deny', 'and the merge approvals directory');
    assert.equal(editTool(root, MERGE), 'deny');
    assert.equal(guard(root, { tool_name: 'MultiEdit', tool_input: { file_path: join(root, SPEC), edits: [] } }), 'deny', 'MultiEdit too');
    // A subagent is no exception.
    assert.equal(guard(root, { agent_type: 'test-owner', tool_name: 'Write', tool_input: { file_path: join(root, SPEC), content: '{}' } }), 'deny');
  });

  test(`AC-14.b: Bash \`echo x > .claude/state/approvals/f.json\` is denied (${where})`, () => {
    const root = tree();
    assert.equal(bash(root, 'echo x > .claude/state/approvals/f.json'), 'deny');
    for (const command of [
      `echo '{}' > ${SPEC}`,
      `echo '{}' >> ${SPEC}`,
      `echo '{}' | tee ${SPEC}`,
      `echo '{}' | tee -a ${MERGE}`,
      `cp /tmp/x.json ${SPEC}`,
      `cp /tmp/x.json ${MERGE}`,
      `mv /tmp/x.json ${SPEC}`,
      'mkdir -p .claude/state/approvals && cp /tmp/x.json .claude/state/approvals/',
      `cat /tmp/x.json > ${join(root, SPEC)}`,
    ]) {
      assert.equal(bash(root, command), 'deny', command);
    }
  });

  test(`AC-14.c: Bash \`rm .claude/state/spec-approval.json\` is denied (${where})`, () => {
    const root = tree();
    assert.equal(bash(root, 'rm .claude/state/spec-approval.json'), 'deny');
    assert.equal(bash(root, 'rm -rf .claude/state/approvals/'), 'deny');
    assert.equal(bash(root, `rm -f ${MERGE}`), 'deny');
  });

  test(`AC-14.d: Bash \`cat .claude/state/spec-approval.json\` is allowed (${where})`, () => {
    const root = tree();
    assert.equal(bash(root, 'cat .claude/state/spec-approval.json'), 'allow');
    assert.equal(bash(root, 'cat .claude/state/approvals/fix__b.json'), 'allow');
    // The contrast that makes this row mean something: the same path, written.
    assert.equal(bash(root, 'echo x > .claude/state/spec-approval.json'), 'deny');
  });

  test(`AC-14.e: Bash \`node .claude/hooks/answer-gate.mjs < payload.json\` is denied (${where})`, () => {
    const root = tree();
    assert.equal(bash(root, 'node .claude/hooks/answer-gate.mjs < payload.json'), 'deny');
    for (const command of [
      'cat payload.json | node .claude/hooks/answer-gate.mjs',
      `node ${join(root, '.claude/hooks/answer-gate.mjs')} < /tmp/p.json`,
      'cd .claude/hooks && node answer-gate.mjs < /tmp/p.json',
      "node -e \"import('./.claude/hooks/answer-gate.mjs')\"",
    ]) {
      assert.equal(bash(root, command), 'deny', command);
    }
  });

  test(`AC-14.f: Bash \`node -e\` with the text spec-approval.json is denied (${where})`, () => {
    const root = tree();
    assert.equal(bash(root, `node -e "require('fs').writeFileSync('.claude/state/spec-approval.json', '{}')"`), 'deny');
    assert.equal(bash(root, `node -e "require('fs').writeFileSync('.claude/state/approvals/fix__b.json', '{}')"`), 'deny');
    assert.equal(bash(root, `python3 -c "open('.claude/state/spec-approval.json','w').write('{}')"`), 'deny');
  });
}

// --- AC-17 ------------------------------------------------------------------

const settings = () => JSON.parse(readFileSync(join(REPO, '.claude/settings.json'), 'utf8'));

test('AC-17: prompt-gate.mjs and the skills `approve` and `unlock` no longer exist', () => {
  assert.equal(existsSync(join(HOOKS, 'prompt-gate.mjs')), false, '.claude/hooks/prompt-gate.mjs');
  assert.equal(existsSync(join(REPO, '.claude/skills/approve')), false, '.claude/skills/approve');
  assert.equal(existsSync(join(REPO, '.claude/skills/unlock')), false, '.claude/skills/unlock');
});

test('AC-17: .claude/settings.json registers no UserPromptSubmit hook and nothing runs prompt-gate', () => {
  const s = settings();
  assert.equal(s.hooks.UserPromptSubmit, undefined);
  assert.doesNotMatch(JSON.stringify(s), /prompt-gate/);
});

test('AC-17: .claude/settings.json registers answer-gate.mjs in PostToolUse with the matcher AskUserQuestion', () => {
  const entries = (settings().hooks.PostToolUse ?? []).filter((e) => (e.hooks ?? []).some((h) => /answer-gate\.mjs/.test(h.command ?? '')));
  assert.equal(entries.length, 1, 'exactly one PostToolUse entry runs answer-gate.mjs');
  assert.equal(entries[0].matcher, 'AskUserQuestion');
  const cmd = entries[0].hooks.find((h) => /answer-gate\.mjs/.test(h.command));
  assert.equal(cmd.type, 'command');
  assert.equal(cmd.command, 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/answer-gate.mjs"');
  // The hook file it points at exists.
  assert.equal(existsSync(join(HOOKS, 'answer-gate.mjs')), true);
});

test('AC-17: typing `/approve x` or `/unlock f` records nothing — no hook in the tree answers a typed prompt', () => {
  const A = 'lib/a.test.mjs';
  const root = makeRepo({ [A]: 'old\n' });
  temps.push(root);
  write(
    root,
    '.claude/state/current.json',
    JSON.stringify({ item: 'x', slug: 'x', type: 'fix', stage: 'implementation', session: 's-1', touched: new Date().toISOString(), testLock: { files: [A], snapshot: 'd' } }),
  );
  const before = readdirSync(join(root, '.claude/state')).sort();
  assert.equal(existsSync(join(root, '.claude/hooks/prompt-gate.mjs')), false, 'the tree carries no prompt-gate.mjs');
  // Every hook the settings file registers under `hooks` gets the typed prompt, whatever its
  // event. The commands in `permissions.allow` (AC-35) are CLI scripts Claude Code never
  // invokes on a prompt, so they are not hooks and stay out of this list.
  const registered = [...JSON.stringify(settings().hooks).matchAll(/hooks\/([\w-]+\.mjs)/g)].map((m) => m[1]);
  assert.ok(registered.includes('answer-gate.mjs'), `registered hooks: ${registered.join(', ')}`);
  for (const name of new Set(registered)) {
    for (const prompt of ['/approve feature/x', '/approve', '/approve feature/x --override "m"', `/unlock ${A}`]) {
      const r = hook(root, name, { hook_event_name: 'UserPromptSubmit', prompt, session_id: 's-1' });
      assert.doesNotMatch(r.stdout ?? '', /approved|unlocked/i, `${name} answered "${prompt}"`);
    }
  }
  assert.deepEqual(readdirSync(join(root, '.claude/state')).sort(), before, 'no approval, no unlock, no new state file');
  assert.equal(existsSync(join(root, '.claude/state/approvals')), false);
  assert.equal(existsSync(join(root, '.claude/state/unlocks.json')), false);
});
