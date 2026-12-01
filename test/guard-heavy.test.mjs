// Fix heavy-step-queue — `guard-heavy.mjs`, the PreToolUse(Bash) rail that
// denies the MAIN agent's raw test commands inside .claude/worktrees/* and
// points at the queued way to run them.
// Run: node --test .claude/hooks/guard-heavy.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const REPO = join(HOOKS, '..', '..');
const GUARD = join(HOOKS, 'guard-heavy.mjs');

const project = realpathSync(mkdtempSync(join(tmpdir(), 'heavy-guard-')));
const worktree = join(project, '.claude', 'worktrees', 'some-item');
mkdirSync(join(worktree, 'server'), { recursive: true });

function guard(command, { cwd = worktree, agentId } = {}) {
  const payload = {
    session_id: 's-1',
    hook_event_name: 'PreToolUse',
    cwd,
    tool_name: 'Bash',
    tool_input: { command, description: 'x' },
    ...(agentId ? { agent_id: agentId, agent_type: 'test-writer' } : {}),
  };
  const env = { ...process.env, CLAUDE_PROJECT_DIR: project };
  delete env.HEAVY_SLOT_ID;
  const r = spawnSync(process.execPath, [GUARD], { cwd, input: JSON.stringify(payload), encoding: 'utf8', env });
  let decision = 'allow';
  let reason = '';
  if (r.stdout && r.stdout.trim()) {
    try {
      const out = JSON.parse(r.stdout);
      decision = out.hookSpecificOutput?.permissionDecision || 'allow';
      reason = out.hookSpecificOutput?.permissionDecisionReason || '';
    } catch {
      /* non-JSON stdout is not a decision */
    }
  }
  return { decision, reason, status: r.status, stderr: r.stderr };
}

function denied(cmd, opts) {
  const r = guard(cmd, opts);
  assert.equal(r.status, 0, `${cmd}: the guard itself must not crash: ${r.stderr}`);
  assert.equal(r.decision, 'deny', `${cmd} must be denied`);
  return r;
}

function allowed(cmd, opts) {
  const r = guard(cmd, opts);
  assert.equal(r.status, 0, `${cmd}: the guard itself must not crash: ${r.stderr}`);
  assert.notEqual(r.decision, 'deny', `${cmd} must be allowed: ${r.reason}`);
  return r;
}

// --------------------------------------------------------------------- AC-37

const DENY = [
  'npm test',
  'npm run test',
  'npm run test:db',
  'npm run test:watch',
  'npm --prefix server test',
  'npm --prefix server run test:db',
  'npm --prefix frontend test -- src/a.test.tsx',
  'npx jest src/a.spec.ts',
  'npx vitest run',
  'npx --prefix frontend vitest run',
  'npx stryker run',
  'npx playwright test',
  'cd server && npm test',
  'cd frontend && CI=1 npx vitest run',
  'FOO=1 BAR=2 npx jest',
  'git status; npm test',
  'ls || npm run test',
  'git diff | npx jest --listTests',
  'echo start\nnpm --prefix socket test',
];

test('AC-37: the main agent in .claude/worktrees/<name>/ is denied raw test runners at the start of any segment', () => {
  for (const cmd of DENY) denied(cmd);
});

// --------------------------------------------------------------------- AC-38

test('AC-38: the deny message names the queued command — heavy-slot run for jest/vitest/npm test*, round premutate for stryker, run.mjs for playwright', () => {
  for (const cmd of ['npm --prefix server test', 'npx jest src/a.spec.ts', 'npx vitest run', 'npm run test:db']) {
    const r = denied(cmd);
    assert.ok(r.reason.includes(`node .claude/hooks/heavy-slot.mjs run -- ${cmd}`), `${cmd}: ${r.reason}`);
  }
  assert.ok(denied('npx stryker run').reason.includes('node .claude/hooks/wf.mjs round premutate'));
  assert.ok(denied('npx playwright test').reason.includes('node scripts/e2e/run.mjs'));
});

// --------------------------------------------------------------------- AC-39

test('AC-39: the same commands are allowed for a subagent (agent_id present) and in the main checkout', () => {
  for (const cmd of DENY) {
    allowed(cmd, { agentId: 'agent-123' });
    allowed(cmd, { cwd: project });
  }
});

// --------------------------------------------------------------------- AC-40

test('AC-40: no deny when the pattern is not at a segment start, nor for the gate\'s own queued commands', () => {
  for (const cmd of [
    'git commit -m "roda npm test"',
    'grep -n "npx jest" server/package.json',
    'echo npx vitest',
    'node .claude/hooks/gate-mechanic.mjs',
    'node .claude/hooks/gate-mechanic.mjs --json',
    'node .claude/hooks/wf.mjs round premutate',
    'node .claude/hooks/heavy-slot.mjs run -- npm --prefix server test',
    'node .claude/hooks/heavy-slot.mjs status',
    'node scripts/e2e/run.mjs',
    'npm install',
    'npm run lint',
    'npx prettier --check .',
  ]) {
    allowed(cmd);
  }
});

// --------------------------------------------------------------------- AC-41

test('AC-41: settings.json registers guard-heavy.mjs on PreToolUse with matcher Bash, keeping the existing hooks', () => {
  const settings = JSON.parse(readFileSync(join(REPO, '.claude', 'settings.json'), 'utf8'));
  const pre = settings.hooks.PreToolUse;
  const want = 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/guard-heavy.mjs"';
  const reg = pre.find((m) => m.hooks.some((h) => h.command === want));
  assert.ok(reg, 'guard-heavy registered');
  assert.equal(reg.matcher, 'Bash');
  assert.equal(reg.hooks.find((h) => h.command === want).type, 'command');
  const all = JSON.stringify(settings);
  // prompt-gate.mjs left with the typed /unlock and /approve (feature
  // pipeline-exemplos-autonomia): it is no longer one of the hooks to keep.
  for (const kept of ['guard-stage.mjs', 'guard-worktree-path.mjs', 'unlock-record.mjs', 'guard-completion.mjs']) {
    assert.ok(all.includes(`.claude/hooks/${kept}`), `${kept} still registered`);
  }
});
