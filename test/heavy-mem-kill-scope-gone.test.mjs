// Fix heavy-step-oom-auto-resume — AC-9 on a real machine: the scope's cgroup
// is removed when its last process exits, so oom_kill must be sampled while
// the command runs.
// Run: node --test .claude/hooks/heavy-mem-kill-scope-gone.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { scrubEnv, killAll, childEnv, tmp, gitRepo, fakeSystemd, HEAVY_LIB } from './heavy-kit.mjs';

scrubEnv();
after(() => killAll());

// oom_kill rises in the scope, the command lingers, then the scope dir is
// removed (as systemd does) before the command exits with status 1.
const COMMAND = [
  "const fs = require('node:fs'); const path = require('node:path');",
  "const root = path.join(process.env.HEAVY_CGROUP_FS, 'fake');",
  "const d = fs.readdirSync(root).find((x) => x.startsWith('gated-heavy-' + process.env.HEAVY_SLOT_ID + '-'));",
  "fs.writeFileSync(path.join(root, d, 'memory.events'), 'low 0\\nhigh 0\\nmax 0\\noom 1\\noom_kill 1\\n');",
  'setTimeout(() => {',
  '  fs.rmSync(path.join(root, d), { recursive: true, force: true });',
  '  process.exit(1);',
  '}, 600);',
].join('\n');

test('AC-9 heavy-mem-kill-scope-gone: oom_kill seen during the run, scope removed before status 1 → 76', () => {
  const sd = fakeSystemd();
  const env = childEnv({ ...sd.env, HEAVY_SLOT_DIR: tmp('heavy-kill-gone-'), HEAVY_SLOT_KILL_GRACE_MS: '300', HEAVY_SLOT_POLL_MS: '20' });
  const r = spawnSync(process.execPath, [HEAVY_LIB, 'run', '--', process.execPath, '-e', COMMAND], { cwd: gitRepo('kill-gone-wt'), env, encoding: 'utf8', timeout: 60000 });
  assert.equal(r.status, 76, r.stderr);
  assert.ok(r.stderr.includes('heavy: killed by memory pressure (run)'), r.stderr);
});
