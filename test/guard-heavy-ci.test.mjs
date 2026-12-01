// Fix e2e-stack-heavy-queue AC-11 — guard-heavy.mjs denies `CI=<value> node scripts/e2e/run.mjs`
// in a worktree (the CI shortcut would bypass the heavy queue unseen).
// Run: node --test .claude/hooks/guard-heavy-ci.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { specRows } = require('../../spec-rows/load.cjs');

const HOOKS = dirname(fileURLToPath(import.meta.url));
const GUARD = join(HOOKS, 'guard-heavy.mjs');

const project = realpathSync(mkdtempSync(join(tmpdir(), 'heavy-guard-ci-')));
const worktree = join(project, '.claude', 'worktrees', 'some-item');
mkdirSync(join(worktree, 'server'), { recursive: true });

function guard(command, { cwd, agentType }) {
  const payload = {
    session_id: 's-1',
    hook_event_name: 'PreToolUse',
    cwd,
    tool_name: 'Bash',
    tool_input: { command, description: 'x' },
    ...(agentType ? { agent_id: 'agent-123', agent_type: agentType } : {}),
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

const strip = (s) => s.replace(/`/g, '');

for (const row of specRows('e2e-stack-heavy-queue', 'AC-11')) {
  test(`e2e-stack-heavy-queue AC-11.${row.ex}: ${strip(row.comando)} (${strip(row.quem)}, ${row.onde}) → ${row['esperado']}`, () => {
    const command = strip(row.comando);
    const agentType = strip(row.quem) === 'pipeline-stage' ? 'pipeline-stage' : undefined;
    const cwd = row.onde === 'worktree' ? worktree : project;
    const r = guard(command, { cwd, agentType });
    assert.equal(r.status, 0, `the guard itself must not crash: ${r.stderr}`);
    const want = row['esperado'];
    if (row.ex === 'f') {
      // esperado: não negado por esta regra
      assert.ok(!r.reason.includes('scripts/e2e/run.mjs'), `not the CI/e2e rule: ${r.reason}`);
    } else if (want.startsWith('negado')) {
      assert.equal(r.decision, 'deny', `${command} must be denied`);
      if (row.ex === 'a') {
        assert.ok(r.reason.includes('node scripts/e2e/run.mjs'), r.reason);
        assert.ok(!r.reason.includes('CI=1 node scripts/e2e/run.mjs'), 'the named command carries no CI');
      }
    } else if (want.startsWith('permitido')) {
      assert.notEqual(r.decision, 'deny', `${command} must be allowed: ${r.reason}`);
    } else {
      assert.fail(`unhandled esperado: ${want}`);
    }
  });
}
