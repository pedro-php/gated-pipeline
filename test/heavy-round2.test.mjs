// Regressions from gate round 2 of fix heavy-step-queue.
//   R2-1 (AC-42) a heavy step whose cwd is inside a git SUBMODULE of root (its
//        `.git` is a file too, pointing into `.git/modules/`) was taken for
//        another tree and no longer counted for root.
//   R2-2 (AC-13) a signal landing while the slot is being granted must not let
//        `fn` start: nothing of the step may run once the owner was stopped.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HEAVY_LIB, scrubEnv, childEnv, tmp, sleep, killAll, heavyLib, entriesOf } from './heavy-kit.mjs';

scrubEnv();
const kids = new Set();
const kid = (c) => (kids.add(c), c);
after(async () => {
  for (const c of kids) {
    try {
      c.kill('SIGKILL');
    } catch {
      /* gone */
    }
  }
  await killAll();
});

test('heavy-step-queue R2-1 AC-42: a heavy step inside a submodule of root counts for root', async () => {
  const { heavyStepRunning } = await heavyLib();
  const wt = join(tmp('heavy-r2-sub-'), 'wt');
  mkdirSync(join(wt, '.claude', 'hooks'), { recursive: true });
  writeFileSync(join(wt, '.git'), 'gitdir: /x/.git/worktrees/wt\n');
  writeFileSync(join(wt, '.claude', 'hooks', 'heavy-slot.mjs'), 'setTimeout(() => {}, 60000);\n');
  const sub = join(wt, 'gateway-go');
  mkdirSync(sub);
  writeFileSync(join(sub, '.git'), 'gitdir: ../.git/modules/gateway-go\n');
  const nestedSub = join(sub, 'gateway-lib');
  mkdirSync(nestedSub);
  writeFileSync(join(nestedSub, '.git'), 'gitdir: ../../.git/modules/gateway-go/modules/gateway-lib\n');

  const step = kid(
    spawn(process.execPath, ['../.claude/hooks/heavy-slot.mjs', 'run', '--', 'go', 'test'], { cwd: sub, stdio: 'ignore' }),
  );
  try {
    await sleep(300);
    assert.equal(heavyStepRunning(wt), true, 'a step in a submodule of root counts for root');
  } finally {
    step.kill('SIGKILL');
  }
  const deep = kid(
    spawn(process.execPath, ['../../.claude/hooks/heavy-slot.mjs', 'run', '--', 'go', 'test'], { cwd: nestedSub, stdio: 'ignore' }),
  );
  try {
    await sleep(300);
    assert.equal(heavyStepRunning(wt), true, 'a step in a nested submodule of root counts for root');
  } finally {
    deep.kill('SIGKILL');
  }

  // A linked worktree nested under root, with a RELATIVE gitdir into
  // `.git/worktrees/`, is still another tree.
  const linked = join(wt, 'inner');
  mkdirSync(linked);
  writeFileSync(join(linked, '.git'), 'gitdir: ../.git/worktrees/inner\n');
  const other = kid(
    spawn(process.execPath, ['../.claude/hooks/heavy-slot.mjs', 'run', '--', 'go', 'test'], { cwd: linked, stdio: 'ignore' }),
  );
  try {
    await sleep(300);
    assert.equal(heavyStepRunning(wt), false, 'a step of a nested linked worktree is not root\'s');
    assert.equal(heavyStepRunning(linked), true, 'it is the nested worktree\'s own');
  } finally {
    other.kill('SIGKILL');
  }
});

test('heavy-step-queue R2-2 AC-13: a signal landing while the slot is granted never starts fn', async () => {
  const d = tmp('heavy-r2-grant-');
  const owner = join(d, 'owner.mjs');
  // The owner emits SIGTERM from inside the very queue write that grants its
  // slot: the signal lands after the grant and before fn could be called.
  writeFileSync(
    owner,
    `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const d = ${JSON.stringify(d)};
const realRename = fs.renameSync;
let fired = false;
fs.renameSync = function (src, dest, ...rest) {
  let granted = false;
  if (!fired && String(dest).endsWith('queue.json')) {
    try {
      const q = JSON.parse(fs.readFileSync(src, 'utf8'));
      granted = q.entries.some((e) => e.pid === process.pid && e.state === 'running');
    } catch {}
  }
  const out = realRename.call(this, src, dest, ...rest);
  if (granted) {
    fired = true;
    fs.writeFileSync(d + '/granted', '1');
    process.emit('SIGTERM', 'SIGTERM');
  }
  return out;
};
syncBuiltinESMExports();
const { withHeavySlot } = await import(${JSON.stringify(pathToFileURL(HEAVY_LIB).href)});
await withHeavySlot('mechanic', async (slot) => {
  fs.writeFileSync(d + '/fn-ran', '1');
  await slot.run('true', []);
}, { dir: d + '/q', root: d, pollMs: 20, killGraceMs: 300 });
`,
  );
  const p = kid(spawn(process.execPath, [owner], { env: childEnv(), stdio: ['ignore', 'ignore', 'pipe'] }));
  let err = '';
  p.stderr.on('data', (b) => (err += b));
  const code = await new Promise((r) => p.once('exit', (c) => r(c)));
  assert.equal(existsSync(join(d, 'granted')), true, `the slot was granted; stderr: ${err}`);
  assert.equal(existsSync(join(d, 'fn-ran')), false, 'fn must not run after the stop');
  assert.equal(code, 143);
  assert.deepEqual(entriesOf(join(d, 'q')), [], 'the entry is gone');
});
